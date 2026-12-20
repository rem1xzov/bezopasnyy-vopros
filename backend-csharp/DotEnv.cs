namespace BezopasnyyVopros.Backend;

/// <summary>
/// Минимальный загрузчик файла .env из корня проекта: строки KEY=VALUE,
/// пустые строки и комментарии (#) пропускаются. Настоящие переменные
/// окружения имеют приоритет. Содержимое файла никуда не выводится.
/// </summary>
public static class DotEnv
{
    public static void Load(string siteRoot)
    {
        var path = Path.Combine(siteRoot, ".env");
        if (!File.Exists(path))
        {
            return;
        }

        string[] lines;
        try
        {
            lines = File.ReadAllLines(path);
        }
        catch (IOException)
        {
            return;
        }
        catch (UnauthorizedAccessException)
        {
            return;
        }

        foreach (var rawLine in lines)
        {
            var line = rawLine.Trim();
            if (line.Length == 0 || line.StartsWith('#'))
            {
                continue;
            }
            if (line.StartsWith("export ", StringComparison.Ordinal))
            {
                line = line[7..].TrimStart();
            }

            var separator = line.IndexOf('=');
            if (separator <= 0)
            {
                continue;
            }

            var name = line[..separator].Trim();
            var value = line[(separator + 1)..].Trim();
            if (value.Length >= 2 &&
                ((value[0] == '"' && value[^1] == '"') || (value[0] == '\'' && value[^1] == '\'')))
            {
                value = value[1..^1];
            }
            if (name.Length == 0 || Environment.GetEnvironmentVariable(name) is not null)
            {
                continue;
            }

            try
            {
                Environment.SetEnvironmentVariable(name, value);
            }
            catch (ArgumentException)
            {
                // Некорректное имя переменной — пропускаем строку.
            }
        }
    }
}
