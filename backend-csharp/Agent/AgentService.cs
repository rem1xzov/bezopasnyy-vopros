namespace BezopasnyyVopros.Backend.Agent;

public sealed record AgentMessage(string Role, string Content);

public sealed record ModelResponse(string Text, bool UsedSearch);

public sealed record AgentResult(string Status, string Reply, bool UsedSearch = false);

public interface IAgentModel
{
    string ModelName { get; }

    bool SupportsBuiltInSearch { get; }

    Task<ModelResponse> GenerateAsync(
        string system,
        IReadOnlyList<AgentMessage> messages,
        bool useWebSearch,
        CancellationToken cancellationToken);
}

/// <summary>
/// Один разговор с помощником. История живёт только в памяти процесса,
/// обрезается до 12 сообщений и очищается по запросу /api/agent/reset.
/// </summary>
public sealed class AgentService
{
    public const string AgentVersion = "0.2.0-csharp";

    public const string NotConfiguredReply =
        "Живой помощник пока не подключён. Я могу объяснить проверенные темы: запись к врачу, вход на портал, пенсии, справки и защиту от мошенников. Если нужен человек, позвоните в поддержку: 8 800 100 70 10.";

    public const string ModelErrorReply =
        "Не получилось подготовить ответ. Попробуйте ещё раз или позвоните в поддержку: 8 800 100 70 10.";

    private readonly IAgentModel? _model;
    private readonly int _maxHistoryMessages;
    private readonly List<AgentMessage> _history = new();

    public AgentService(IAgentModel? model, int maxHistoryMessages = 12)
    {
        _model = model;
        _maxHistoryMessages = maxHistoryMessages;
    }

    public async Task<AgentResult> RespondAsync(string rawMessage, CancellationToken cancellationToken = default)
    {
        var decision = SafetyPolicy.EvaluateUserMessage(rawMessage);

        if (decision.Action == PolicyAction.Urgent)
        {
            return new AgentResult("urgent", decision.Reply ?? SafetyPolicy.UrgentGeneric);
        }

        if (decision.Action == PolicyAction.Refuse)
        {
            return new AgentResult("refused", decision.Reply ?? SafetyPolicy.RefusalReplies["offtopic"]);
        }

        if (_model is null)
        {
            return new AgentResult("not_configured", NotConfiguredReply);
        }

        _history.Add(new AgentMessage("user", decision.Redacted ?? string.Empty));
        TrimHistory();

        var messages = _history.ToArray();

        try
        {
            var response = await _model
                .GenerateAsync(
                    SystemPrompt.Build(_model.SupportsBuiltInSearch, DateTime.Now),
                    messages,
                    _model.SupportsBuiltInSearch,
                    cancellationToken)
                .ConfigureAwait(false);

            var reply = SafetyPolicy.SanitizeModelOutput(response.Text);
            _history.Add(new AgentMessage("assistant", reply));
            TrimHistory();

            return new AgentResult("ok", reply, response.UsedSearch);
        }
        catch
        {
            if (_history.Count > 0 && _history[^1].Role == "user")
            {
                _history.RemoveAt(_history.Count - 1);
            }
            return new AgentResult("error", ModelErrorReply);
        }
    }

    private void TrimHistory()
    {
        while (_history.Count > _maxHistoryMessages)
        {
            _history.RemoveAt(0);
        }
        while (_history.Count > 0 && _history[0].Role != "user")
        {
            _history.RemoveAt(0);
        }
    }
}
