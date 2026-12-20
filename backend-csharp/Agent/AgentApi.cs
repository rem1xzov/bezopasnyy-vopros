using System.Text.Json;
using Microsoft.AspNetCore.Http;

namespace BezopasnyyVopros.Backend.Agent;

/// <summary>
/// HTTP-обработчики /api/agent и /api/agent/reset. Повторяют контракт
/// Node-сервера: лимит тела 16 КБ, JSON, ограничение частоты по IP,
/// сессии и история только в памяти, без cookies и без логов запросов.
/// </summary>
public sealed class AgentApi
{
    public const int BodyLimit = 16 * 1024;
    private const int MaxSessions = 500;
    private const int MaxRequestedSessionLength = 100;

    private static readonly TimeSpan SessionTtl = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan RateWindow = TimeSpan.FromMinutes(1);

    private readonly IAgentModel? _model;
    private readonly int _rateLimit;
    private readonly object _lock = new();
    private readonly Dictionary<string, SessionEntry> _sessions = new(StringComparer.Ordinal);
    private readonly Dictionary<string, List<DateTime>> _rateBuckets = new(StringComparer.Ordinal);
    private readonly Func<DateTime> _now;

    private sealed class SessionEntry
    {
        public required AgentService Agent { get; init; }

        public required SemaphoreSlim Gate { get; init; }

        public DateTime LastUsedUtc { get; set; }
    }

    public AgentApi(IAgentModel? model, Func<DateTime>? now = null)
    {
        _model = model;
        _now = now ?? (() => DateTime.UtcNow);
        _rateLimit = ReadRateLimit();
    }

    public Task HandleAgentAsync(HttpContext context) => HandleAsync(context, isReset: false);

    public Task HandleResetAsync(HttpContext context) => HandleAsync(context, isReset: true);

    private static int ReadRateLimit()
    {
        var raw = Environment.GetEnvironmentVariable("AGENT_RATE_LIMIT");
        if (string.IsNullOrWhiteSpace(raw))
        {
            return 20;
        }
        if (!int.TryParse(raw.Trim(), out var value))
        {
            return 20;
        }
        // Как в Node-сервере: 0 или отрицательное число отключает ограничение.
        return value <= 0 ? 0 : value;
    }

    private async Task HandleAsync(HttpContext context, bool isReset)
    {
        if (!AllowRequest(context))
        {
            context.Response.Headers["Retry-After"] = "60";
            await WriteJsonAsync(
                context,
                StatusCodes.Status429TooManyRequests,
                new
                {
                    status = "rate_limited",
                    reply = "Слишком много сообщений подряд. Подождите минуту и попробуйте снова.",
                }).ConfigureAwait(false);
            return;
        }

        var contentType = context.Request.ContentType ?? string.Empty;
        if (!contentType.Contains("application/json", StringComparison.OrdinalIgnoreCase))
        {
            await WriteJsonAsync(
                context,
                StatusCodes.Status415UnsupportedMediaType,
                new { status = "error", reply = "Нужен JSON." }).ConfigureAwait(false);
            return;
        }

        byte[]? bodyBytes;
        try
        {
            bodyBytes = await ReadLimitedBodyAsync(context.Request, context.RequestAborted).ConfigureAwait(false);
        }
        catch
        {
            await WriteJsonAsync(
                context,
                StatusCodes.Status400BadRequest,
                new { status = "error", reply = "Некорректный запрос." }).ConfigureAwait(false);
            return;
        }

        if (bodyBytes is null)
        {
            await WriteJsonAsync(
                context,
                StatusCodes.Status413PayloadTooLarge,
                new { status = "error", reply = "Некорректный запрос." }).ConfigureAwait(false);
            return;
        }

        JsonDocument? document = null;
        try
        {
            if (bodyBytes.Length > 0)
            {
                document = JsonDocument.Parse(bodyBytes);
            }
            var root = document?.RootElement ?? default;
            var sessionIdValue = GetString(root, "sessionId");

            if (isReset)
            {
                var requested = Truncate(sessionIdValue, MaxRequestedSessionLength);
                if (!string.IsNullOrEmpty(requested))
                {
                    lock (_lock)
                    {
                        var now = _now();
                        PruneSessionsLocked(now);
                        _sessions.Remove(requested);
                    }
                }
                await WriteJsonAsync(context, StatusCodes.Status200OK, new { ok = true }).ConfigureAwait(false);
                return;
            }

            var message = GetString(root, "message") ?? string.Empty;
            if (string.IsNullOrWhiteSpace(message))
            {
                await WriteJsonAsync(
                    context,
                    StatusCodes.Status400BadRequest,
                    new { status = "error", reply = "Напишите вопрос." }).ConfigureAwait(false);
                return;
            }

            string? requestedSession;
            if (context.Request.Headers.TryGetValue("X-Agent-Session", out var headerValues))
            {
                requestedSession = headerValues.ToString();
            }
            else
            {
                requestedSession = sessionIdValue;
            }

            var (id, entry) = GetSession(requestedSession);
            AgentResult result;
            await entry.Gate.WaitAsync(context.RequestAborted).ConfigureAwait(false);
            try
            {
                result = await entry.Agent.RespondAsync(message, context.RequestAborted).ConfigureAwait(false);
            }
            finally
            {
                entry.Gate.Release();
            }

            await WriteJsonAsync(
                context,
                StatusCodes.Status200OK,
                new
                {
                    status = result.Status,
                    reply = result.Reply,
                    sessionId = id,
                    usedSearch = result.UsedSearch,
                }).ConfigureAwait(false);
        }
        catch (JsonException)
        {
            await WriteJsonAsync(
                context,
                StatusCodes.Status400BadRequest,
                new { status = "error", reply = "Некорректный запрос." }).ConfigureAwait(false);
        }
        finally
        {
            document?.Dispose();
        }
    }

    private bool AllowRequest(HttpContext context)
    {
        if (_rateLimit <= 0)
        {
            return true;
        }

        var key = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var now = _now();
        lock (_lock)
        {
            if (!_rateBuckets.TryGetValue(key, out var timestamps))
            {
                timestamps = new List<DateTime>();
                _rateBuckets[key] = timestamps;
            }
            timestamps.RemoveAll(timestamp => now - timestamp >= RateWindow);
            if (timestamps.Count >= _rateLimit)
            {
                PruneBucketsLocked(now);
                return false;
            }
            timestamps.Add(now);
            PruneBucketsLocked(now);
            return true;
        }
    }

    private void PruneBucketsLocked(DateTime now)
    {
        var empty = new List<string>();
        foreach (var (key, timestamps) in _rateBuckets)
        {
            timestamps.RemoveAll(timestamp => now - timestamp >= RateWindow);
            if (timestamps.Count == 0)
            {
                empty.Add(key);
            }
        }
        foreach (var key in empty)
        {
            _rateBuckets.Remove(key);
        }
    }

    private (string Id, SessionEntry Entry) GetSession(string? requestedSession)
    {
        var now = _now();
        lock (_lock)
        {
            PruneSessionsLocked(now);
            var requested = Truncate(requestedSession, MaxRequestedSessionLength);
            if (!string.IsNullOrEmpty(requested) && _sessions.TryGetValue(requested, out var existing))
            {
                existing.LastUsedUtc = now;
                return (requested, existing);
            }

            var id = Guid.NewGuid().ToString("D");
            var created = new SessionEntry
            {
                Agent = new AgentService(_model),
                Gate = new SemaphoreSlim(1, 1),
                LastUsedUtc = now,
            };
            _sessions[id] = created;
            return (id, created);
        }
    }

    private void PruneSessionsLocked(DateTime now)
    {
        var expired = new List<string>();
        foreach (var (id, entry) in _sessions)
        {
            if (now - entry.LastUsedUtc > SessionTtl)
            {
                expired.Add(id);
            }
        }
        foreach (var id in expired)
        {
            _sessions.Remove(id);
        }

        if (_sessions.Count <= MaxSessions)
        {
            return;
        }

        var oldest = _sessions
            .OrderBy(pair => pair.Value.LastUsedUtc)
            .Take(_sessions.Count - MaxSessions)
            .Select(pair => pair.Key)
            .ToList();
        foreach (var id in oldest)
        {
            _sessions.Remove(id);
        }
    }

    private static string Truncate(string? value, int maxLength)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }
        return value.Length > maxLength ? value[..maxLength] : value;
    }

    private static string? GetString(JsonElement root, string name)
    {
        if (root.ValueKind != JsonValueKind.Object)
        {
            return null;
        }
        return root.TryGetProperty(name, out var element) && element.ValueKind == JsonValueKind.String
            ? element.GetString()
            : null;
    }

    private static async Task<byte[]?> ReadLimitedBodyAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        if (request.ContentLength is > BodyLimit)
        {
            return null;
        }

        using var buffer = new MemoryStream();
        var chunk = new byte[4096];
        while (true)
        {
            var read = await request.Body.ReadAsync(chunk, cancellationToken).ConfigureAwait(false);
            if (read == 0)
            {
                break;
            }
            if (buffer.Length + read > BodyLimit)
            {
                return null;
            }
            buffer.Write(chunk, 0, read);
        }
        return buffer.ToArray();
    }

    private static async Task WriteJsonAsync(HttpContext context, int statusCode, object payload)
    {
        context.Response.StatusCode = statusCode;
        context.Response.ContentType = "application/json; charset=utf-8";
        await context.Response.WriteAsync(JsonSerializer.Serialize(payload), context.RequestAborted).ConfigureAwait(false);
    }
}
