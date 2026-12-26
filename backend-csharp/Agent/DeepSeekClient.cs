using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace BezopasnyyVopros.Backend.Agent;

/// <summary>
/// Серверный адаптер DeepSeek с текстовым транспортом и JSON по промпту. Ключ берётся только из
/// переменной окружения DEEPSEEK_API_KEY и передаётся только в заголовке
/// Authorization. Запросы и ответы не логируются.
/// </summary>
public sealed class DeepSeekClient : IAgentModel, IDisposable
{
    public const string DefaultBaseUrl = "https://api.deepseek.com";
    public const string DefaultModel = "deepseek-flash";

    public const string EmptyReply =
        "Не получилось подготовить ответ. Попробуйте ещё раз или позвоните в поддержку: 8 800 100 70 10.";

    private static readonly Regex OpeningFenceRe =
        new(@"^```(?:json)?\s*", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex ClosingFenceRe =
        new(@"\s*```$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static readonly string[] SearchUsageFields =
    {
        "web_search_requests", "web_fetch_requests", "tool_search", "tool_fetch", "tool_image_search",
    };

    private readonly HttpClient _http;
    private readonly string _apiKey;
    private readonly string _endpoint;
    private readonly bool _webSearch;

    public string ModelName { get; }

    public bool Configured { get; }

    public bool SupportsBuiltInSearch => Configured && _webSearch;

    private DeepSeekClient(string apiKey, string baseUrl, string model, bool webSearch, TimeSpan timeout)
    {
        _apiKey = apiKey;
        ModelName = model;
        _webSearch = webSearch;
        Configured = !string.IsNullOrWhiteSpace(apiKey);
        _endpoint = $"{baseUrl.TrimEnd('/')}/chat/completions";
        _http = new HttpClient { Timeout = timeout };
    }

    public static DeepSeekClient FromEnvironment()
    {
        var apiKey = (Environment.GetEnvironmentVariable("DEEPSEEK_API_KEY") ?? string.Empty).Trim();
        var baseUrl = Environment.GetEnvironmentVariable("DEEPSEEK_BASE_URL");
        if (string.IsNullOrWhiteSpace(baseUrl))
        {
            baseUrl = DefaultBaseUrl;
        }
        var model = Environment.GetEnvironmentVariable("DEEPSEEK_MODEL");
        if (string.IsNullOrWhiteSpace(model))
        {
            model = DefaultModel;
        }
        var webSearch = !string.Equals(
            Environment.GetEnvironmentVariable("DEEPSEEK_WEB_SEARCH"),
            "off",
            StringComparison.OrdinalIgnoreCase);
        return new DeepSeekClient(apiKey, baseUrl.Trim(), model.Trim(), webSearch, TimeSpan.FromSeconds(25));
    }

    public async Task<ModelResponse> GenerateAsync(
        string system,
        IReadOnlyList<AgentMessage> messages,
        bool useWebSearch,
        CancellationToken cancellationToken)
    {
        if (!Configured)
        {
            throw new InvalidOperationException("DeepSeek is not configured");
        }

        var payloadMessages = new List<Dictionary<string, string>>(messages.Count + 1)
        {
            new() { ["role"] = "system", ["content"] = system },
        };
        foreach (var message in messages)
        {
            payloadMessages.Add(new Dictionary<string, string>
            {
                ["role"] = message.Role,
                ["content"] = message.Content ?? string.Empty,
            });
        }

        var body = new Dictionary<string, object?>
        {
            ["model"] = ModelName,
            ["messages"] = payloadMessages,
            // Web tools and high safety require text transport; the prompt still asks for JSON.
            ["response_format"] = new Dictionary<string, object?> { ["type"] = "text" },
            ["thinking"] = new Dictionary<string, object?> { ["type"] = "disabled" },
            ["safety_check"] = new Dictionary<string, object?> { ["level"] = "high" },
            ["temperature"] = 0.2,
            ["stream"] = false,
        };
        if (useWebSearch && _webSearch)
        {
            body["tools"] = new[] { new Dictionary<string, string> { ["type"] = "deepseek_web_search" } };
        }

        using var request = new HttpRequestMessage(HttpMethod.Post, _endpoint);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);
        request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");

        using var response = await _http
            .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken)
            .ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
        {
            throw new HttpRequestException($"DeepSeek HTTP {(int)response.StatusCode}");
        }

        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        using var document = await JsonDocument
            .ParseAsync(stream, cancellationToken: cancellationToken)
            .ConfigureAwait(false);
        var root = document.RootElement;

        string? content = null;
        JsonElement messageElement = default;
        if (root.TryGetProperty("choices", out var choices) &&
            choices.ValueKind == JsonValueKind.Array &&
            choices.GetArrayLength() > 0)
        {
            var first = choices[0];
            if (first.ValueKind == JsonValueKind.Object &&
                first.TryGetProperty("message", out var message) &&
                message.ValueKind == JsonValueKind.Object)
            {
                messageElement = message;
                if (message.TryGetProperty("content", out var contentElement) &&
                    contentElement.ValueKind == JsonValueKind.String)
                {
                    content = contentElement.GetString();
                }
            }
        }

        if (string.IsNullOrWhiteSpace(content))
        {
            throw new InvalidOperationException("DeepSeek returned an empty response");
        }

        var usedSearch = false;
        if (root.TryGetProperty("usage", out var usage) &&
            usage.ValueKind == JsonValueKind.Object &&
            usage.TryGetProperty("server_tool_use", out var toolUse) &&
            toolUse.ValueKind == JsonValueKind.Object)
        {
            foreach (var field in SearchUsageFields)
            {
                if (toolUse.TryGetProperty(field, out var value) &&
                    value.ValueKind == JsonValueKind.Number &&
                    value.TryGetDouble(out var number) &&
                    number > 0)
                {
                    usedSearch = true;
                }
            }
        }

        if (!usedSearch && messageElement.ValueKind == JsonValueKind.Object)
        {
            if (messageElement.TryGetProperty("annotations", out var annotations) &&
                annotations.ValueKind == JsonValueKind.Array &&
                annotations.GetArrayLength() > 0)
            {
                usedSearch = true;
            }
            if (messageElement.TryGetProperty("server_tool_calls", out var toolCalls) &&
                toolCalls.ValueKind == JsonValueKind.Array &&
                toolCalls.GetArrayLength() > 0)
            {
                usedSearch = true;
            }
        }

        return new ModelResponse(ParseReply(content), usedSearch);
    }

    internal static string ParseReply(string? content)
    {
        var raw = (content ?? string.Empty).Trim();
        raw = OpeningFenceRe.Replace(raw, string.Empty);
        raw = ClosingFenceRe.Replace(raw, string.Empty);
        raw = raw.Trim();

        if (raw.Length == 0)
        {
            return EmptyReply;
        }

        var candidates = new List<string> { raw };
        var start = raw.IndexOf('{');
        var end = raw.LastIndexOf('}');
        if (start != -1 && end > start)
        {
            candidates.Add(raw.Substring(start, end - start + 1));
        }

        foreach (var candidate in candidates)
        {
            try
            {
                using var parsed = JsonDocument.Parse(candidate);
                if (parsed.RootElement.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }

                string? reply = null;
                foreach (var key in new[] { "reply", "answer", "text" })
                {
                    if (parsed.RootElement.TryGetProperty(key, out var value) &&
                        value.ValueKind != JsonValueKind.Null &&
                        value.ValueKind != JsonValueKind.Undefined)
                    {
                        reply = value.ValueKind == JsonValueKind.String ? value.GetString() : value.ToString();
                        break;
                    }
                }

                if (string.IsNullOrWhiteSpace(reply))
                {
                    return EmptyReply;
                }
                return reply;
            }
            catch (JsonException)
            {
                // Пробуем следующий вариант или возвращаем текст как есть.
            }
        }

        // Модель ответила обычным текстом — это всё ещё ответ, его очистит SafetyPolicy.
        return raw;
    }

    public void Dispose()
    {
        _http.Dispose();
    }
}
