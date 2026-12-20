using System.Text;
using BezopasnyyVopros.Backend;
using BezopasnyyVopros.Backend.Agent;

var builder = WebApplication.CreateBuilder(args);
Console.OutputEncoding = Encoding.UTF8;

// Никаких логов запросов: ни адреса, ни тексты сообщений не попадают в консоль.
builder.Logging.ClearProviders();

var siteRoot = SiteLocator.Find(args);
DotEnv.Load(siteRoot);

var host = Environment.GetEnvironmentVariable("HOST");
if (string.IsNullOrWhiteSpace(host))
{
    host = "127.0.0.1";
}
var port = Environment.GetEnvironmentVariable("PORT");
if (string.IsNullOrWhiteSpace(port))
{
    port = "3001";
}
var configuredUrls = Environment.GetEnvironmentVariable("ASPNETCORE_URLS") ?? builder.Configuration["urls"];

builder.WebHost.ConfigureKestrel(options => options.AddServerHeader = false);
if (string.IsNullOrWhiteSpace(configuredUrls))
{
    builder.WebHost.UseUrls($"http://{host}:{port}");
}

var app = builder.Build();

app.Use(async (context, next) =>
{
    ApplySecurityHeaders(context.Response);
    if (context.Request.Path.Value == "/robots.txt")
    {
        // robots.txt читают роботы, а не браузер: CSP только мешает проверкам.
        context.Response.Headers.Remove("Content-Security-Policy");
    }

    try
    {
        await next(context);
    }
    catch
    {
        if (!context.Response.HasStarted)
        {
            context.Response.Clear();
            ApplySecurityHeaders(context.Response);
            await WriteTextAsync(context, StatusCodes.Status500InternalServerError, "Internal Server Error");
        }
    }
});

// Те же правила методов, что у Node-сервера: API принимает только POST,
// статика — только GET и HEAD. Остальное получает 405 с заголовком Allow.
app.Use(async (context, next) =>
{
    var path = context.Request.Path.Value ?? "/";
    if (path is "/api/agent" or "/api/agent/reset")
    {
        if (!HttpMethods.IsPost(context.Request.Method))
        {
            context.Response.Headers["Allow"] = "POST";
            await WriteTextAsync(context, StatusCodes.Status405MethodNotAllowed, "Method Not Allowed");
            return;
        }
    }
    else if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method))
    {
        context.Response.Headers["Allow"] = "GET, HEAD";
        await WriteTextAsync(context, StatusCodes.Status405MethodNotAllowed, "Method Not Allowed");
        return;
    }
    await next(context);
});

using var deepSeek = DeepSeekClient.FromEnvironment();
IAgentModel? model = deepSeek.Configured ? deepSeek : null;
var agentApi = new AgentApi(model);

app.MapPost("/api/agent", agentApi.HandleAgentAsync);
app.MapPost("/api/agent/reset", agentApi.HandleResetAsync);

foreach (var (route, fileName) in PublicFiles)
{
    app.MapMethods(route, new[] { "GET", "HEAD" }, context =>
        ServeStaticAsync(context, siteRoot, fileName));
}

// Перехватываем и пути с точкой (например, /server.mjs), поэтому шаблон {**path}.
app.MapFallback("/{**path}", async context =>
{
    await WriteTextAsync(context, StatusCodes.Status404NotFound, "Not Found");
});

var displayUrl = string.IsNullOrWhiteSpace(configuredUrls) ? $"http://{host}:{port}" : configuredUrls;
Console.WriteLine($"Безопасный вопрос (C#): {displayUrl}");

app.Run();

static async Task ServeStaticAsync(HttpContext context, string siteRoot, string fileName)
{
    var filePath = Path.GetFullPath(Path.Combine(siteRoot, fileName));
    var rootPrefix = siteRoot.EndsWith(Path.DirectorySeparatorChar) ? siteRoot : siteRoot + Path.DirectorySeparatorChar;
    if (!filePath.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
    {
        await WriteTextAsync(context, StatusCodes.Status403Forbidden, "Forbidden");
        return;
    }

    if (!File.Exists(filePath))
    {
        await WriteTextAsync(context, StatusCodes.Status404NotFound, "Not Found");
        return;
    }

    byte[] data;
    try
    {
        data = await File.ReadAllBytesAsync(filePath, context.RequestAborted);
    }
    catch (IOException)
    {
        await WriteTextAsync(context, StatusCodes.Status500InternalServerError, "Internal Server Error");
        return;
    }

    context.Response.StatusCode = StatusCodes.Status200OK;
    context.Response.ContentType = ContentTypeFor(fileName);
    context.Response.ContentLength = data.Length;
    if (!HttpMethods.IsHead(context.Request.Method))
    {
        await context.Response.Body.WriteAsync(data, context.RequestAborted);
    }
}

static string ContentTypeFor(string fileName)
{
    return Path.GetExtension(fileName).ToLowerInvariant() switch
    {
        ".html" => "text/html; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".svg" => "image/svg+xml; charset=utf-8",
        ".webmanifest" => "application/manifest+json; charset=utf-8",
        ".txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
}

static async Task WriteTextAsync(HttpContext context, int statusCode, string text)
{
    var payload = Encoding.UTF8.GetBytes(text);
    context.Response.StatusCode = statusCode;
    context.Response.ContentType = "text/plain; charset=utf-8";
    context.Response.ContentLength = payload.Length;
    if (!HttpMethods.IsHead(context.Request.Method))
    {
        await context.Response.Body.WriteAsync(payload, context.RequestAborted);
    }
}

static void ApplySecurityHeaders(HttpResponse response)
{
    response.Headers["Content-Security-Policy"] =
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
        "font-src 'self'; connect-src 'self'; media-src 'none'; object-src 'none'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; manifest-src 'self'; worker-src 'none'";
    response.Headers["Referrer-Policy"] = "no-referrer";
    response.Headers["Permissions-Policy"] = "microphone=(self), camera=(), geolocation=(), payment=(), usb=()";
    response.Headers["X-Content-Type-Options"] = "nosniff";
    response.Headers["X-Frame-Options"] = "DENY";
    response.Headers["X-Permitted-Cross-Domain-Policies"] = "none";
    response.Headers["Cross-Origin-Opener-Policy"] = "same-origin";
    response.Headers["Cross-Origin-Resource-Policy"] = "same-origin";
    response.Headers["Cache-Control"] = "no-store, max-age=0";
    response.Headers["Pragma"] = "no-cache";
}

partial class Program
{
    // Явный белый список: исходники, тесты, agent/ и backend-csharp/ наружу не отдаются.
    private static readonly IReadOnlyDictionary<string, string> PublicFiles = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["/"] = "index.html",
        ["/index.html"] = "index.html",
        ["/styles.css"] = "styles.css",
        ["/safety.html"] = "safety.html",
        ["/account.html"] = "account.html",
        ["/calls.html"] = "calls.html",
        ["/help.html"] = "help.html",
        ["/quiz.html"] = "quiz.html",
        ["/quiz.js"] = "quiz.js",
        ["/pages.js"] = "pages.js",
        ["/app.js"] = "app.js",
        ["/assistant.js"] = "assistant.js",
        ["/knowledge.js"] = "knowledge.js",
        ["/favicon.svg"] = "favicon.svg",
        ["/logo.svg"] = "logo.svg",
        ["/manifest.webmanifest"] = "manifest.webmanifest",
        ["/robots.txt"] = "robots.txt",
    };
}

static class SiteLocator
{
    public static string Find(string[] args)
    {
        var fromEnvironment = Environment.GetEnvironmentVariable("SITE_ROOT");
        if (!string.IsNullOrWhiteSpace(fromEnvironment))
        {
            return Path.GetFullPath(fromEnvironment);
        }

        var starts = new List<string> { Directory.GetCurrentDirectory(), AppContext.BaseDirectory };
        var contentRootIndex = Array.IndexOf(args, "--contentRoot");
        if (contentRootIndex >= 0 && contentRootIndex + 1 < args.Length)
        {
            starts.Insert(0, args[contentRootIndex + 1]);
        }

        foreach (var start in starts)
        {
            var directory = new DirectoryInfo(Path.GetFullPath(start));
            while (directory is not null)
            {
                if (File.Exists(Path.Combine(directory.FullName, "index.html")) &&
                    File.Exists(Path.Combine(directory.FullName, "styles.css")))
                {
                    return directory.FullName;
                }
                directory = directory.Parent;
            }
        }

        throw new InvalidOperationException(
            "Не найден корень сайта (index.html и styles.css). Запустите бэкенд из папки проекта или задайте SITE_ROOT.");
    }
}
