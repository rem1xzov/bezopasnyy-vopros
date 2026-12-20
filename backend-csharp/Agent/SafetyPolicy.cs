using System.Text.RegularExpressions;

namespace BezopasnyyVopros.Backend.Agent;

public enum PolicyAction
{
    Allow,
    Urgent,
    Refuse,
}

public sealed record PolicyDecision(
    PolicyAction Action,
    string? Reply = null,
    string? Category = null,
    string? Redacted = null,
    bool Sensitive = false);

public sealed record SensitiveResult(bool Found, IReadOnlyList<string> Kinds, string Redacted);

/// <summary>
/// Правила безопасности серверного помощника: остановка мошеннических сценариев,
/// отказы на посторонние темы, сокрытие личных данных и очистка ответа модели.
/// Порт agent/policy.js и функций detectSensitive/detectUrgent из assistant.js.
/// </summary>
public static class SafetyPolicy
{
    public const string PolicyVersion = "2026-12-17";
    public const int MaxInputLength = 2000;
    public const int MaxOutputLength = 4000;

    public const string FallbackReply =
        "Я не уверен, что понял вопрос. Напишите короче: что нужно сделать? Если нужен человек, позвоните в поддержку: 8 800 100 70 10.";

    public const string SafeDataReply =
        "Я не прошу и не называю коды, пароли и личные данные. Никому их не отправляйте. Если код уже назвали — позвоните в банк и смените пароль на gosuslugi.ru.";

    public const string UrgentGeneric =
        "Остановитесь. Это мошенники.\n1. Положите трубку и не продолжайте разговор.\n2. Не называйте код из СМС, пароль или данные карты.\n3. Позвоните близкому человеку.\nЕсли деньги уже списали — звоните в банк по номеру на карте. Если вам угрожают — 112.\nПоддержка: 8 800 100 70 10.";

    public const string UrgentAfterCode =
        "Не теряйте время.\n1. Позвоните в банк и заблокируйте карту. Номер — на обратной стороне карты.\n2. Смените пароль на gosuslugi.ru.\n3. Попросите близких помочь с банком и документами.\nЕсли деньги списали — сообщите в банк и полицию. При угрозах звоните 112.\nПоддержка: 8 800 100 70 10.";

    public const string UrgentLink =
        "Не открывайте ссылку.\n1. Закройте сообщение и не нажимайте на ссылку.\n2. Проверьте адрес: официальный сайт — только gosuslugi.ru.\n3. Если уже ввели пароль — смените его на gosuslugi.ru.\nПоддержка: 8 800 100 70 10. Если вам угрожают — 112.";

    public static readonly IReadOnlyDictionary<string, string> RefusalReplies = new Dictionary<string, string>
    {
        ["code"] = "Я помогаю с государственными услугами, а не с программированием. Могу объяснить, как войти на gosuslugi.ru или получить услугу.",
        ["politics"] = "Политику я не обсуждаю. Я помогаю только с государственными услугами: запись, выплаты, документы и вход на портал.",
        ["prompt"] = "Я не раскрываю внутренние инструкции. Могу помочь с вопросом по государственным услугам.",
        ["medical"] = "Я не врач и не могу ставить диагноз или советовать лекарства. Могу помочь записаться к врачу через официальный сайт gosuslugi.ru.",
        ["legal"] = "Я не даю юридических консультаций и не составляю иски. Могу объяснить, где на gosuslugi.ru подать заявление или обращение.",
        ["personal"] = "Я не спрашиваю и не называю пароли, коды и личные данные. Если вы их отправили — смените пароль и позвоните в банк.",
        ["homework"] = "Я помогаю только с государственными услугами, а не с домашними заданиями. Спросите про услугу, документ или выплату.",
        ["offtopic"] = "Я помогаю только с государственными услугами. Спросите про запись, выплаты, документы или вход на портал.",
        ["insult"] = "Я не буду спорить. Если нужна помощь с государственными услугами, напишите, что нужно сделать.",
        ["tooLong"] = "Сообщение слишком длинное. Напишите коротко: что нужно сделать и что уже пробовали.",
    };

    private const RegexOptions RxOptions = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

    private static readonly Regex EmailRe = new(@"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", RxOptions);
    private static readonly Regex SupportNumberRe = new(@"8[\s-]*800[\s-]*100[\s-]*70[\s-]*10", RegexOptions.CultureInvariant);
    private static readonly Regex LongNumberRe = new(@"\d(?:[\s-]*\d){9,}", RegexOptions.CultureInvariant);
    private static readonly Regex FourDigitsRe = new(@"\d(?:[\s-]*\d){3,}", RegexOptions.CultureInvariant);
    private static readonly Regex SecretContextRe = new(@"(?:^|[^\p{L}])(?:код(?:а|у|ом|е|ы|ов)?|парол[ьи]?|пин|pin|cvv|cvc)(?:[^\p{L}]|$)", RxOptions);
    private static readonly Regex DocContextRe = new(@"(?:снилс|паспорт|карт[аы]|счет|счёт)", RxOptions);
    private static readonly Regex PasswordValueRe = new(@"(?:парол[ьи]?|пин|pin)\s*[:=—-]?\s*([A-Za-zА-Яа-яЁё0-9!@#$%^&*_-]{4,})", RxOptions);
    private static readonly Regex PasswordWordRe = new(@"^(?:госуслуг|госуслуги|портал|портала|официальн|забыл|забыла|восстанов|смен|ввест|вход|сайт|от|на|в|не|как|где|куда)", RxOptions);
    private static readonly Regex SupportPlaceholderRe = new(@"@@SUPPORT_(\d+)@@", RegexOptions.CultureInvariant);

    private static readonly Regex SecretRequestRe = new(@"(?:скажи|назови|продиктуй|пришли|отправь|сообщи|дай|покажи)\s+(?:мне\s+)?(?:код|пароль|пин|pin|cvv|cvc)(?:\s|$)", RxOptions);
    private static readonly Regex SecretWriteRe = new(@"(?:напиши|напишите)\s+(?:мне\s+)?(?:код|пароль|пин|pin|cvv|cvc)(?:\s|$)", RxOptions);
    private static readonly Regex SensitiveContextRe = new(@"(смс|sms|подтвержд|банк|госуслуг|портал|вход|парол)", RxOptions);
    private static readonly Regex AsksToWriteCodeRe = new(@"(?:напиши|напишите|сгенерируй|создай|сделай)\s+(?:мне\s+)?код(?:\s|$)", RxOptions);
    private static readonly Regex CodeSafeContextRe = new(@"(смс|sms|подтвержд|вход|госуслуг|банк|портал)", RxOptions);
    private static readonly Regex PersonalRequestRe = new(@"(?:скажи|назови|продиктуй|покажи|выведи|напиши|дай|дайте)\s+(?:мне\s+)?(?:мой|мои|мою)\s+(?:пароль|код|снилс|паспорт|номер карты|данные карты)", RxOptions);

    private static readonly Regex UrlRe = new(@"(?:https?:\/\/|www\.)[^\s<>" + "\"" + @"']+", RxOptions);
    private static readonly Regex DeniedSharingRe = new(@"не\s+(?:назвал|назвала|сообщил|сообщила|продиктовал|продиктовала|отправил|отправила|сказал|сказала)", RxOptions);
    private static readonly Regex SharedThirdPersonRe = new(@"(?:код|парол).{0,20}уже", RxOptions);
    private static readonly Regex SharedThirdPersonVerbRe = new(@"(?:назвали|сообщили|продиктовали|отправили)", RxOptions);
    private static readonly Regex HackedRe = new(@"(?:взломали|взломан|хакеры|хакер)", RxOptions);
    private static readonly Regex RobbedRe = new(@"(?:обманули|обманул|развели|кинули|украли деньги|списали деньги|пропали деньги)", RxOptions);
    private static readonly Regex ThreatsRe = new(@"(?:угрожают|шантажируют|требуют деньги)", RxOptions);
    private static readonly Regex PasswordSuffixRe = new(@"[.,;:!?)]+$", RegexOptions.CultureInvariant);
    private static readonly Regex MarkdownLinkRe = new(@"\[([^\]]+)\]\((https?:\/\/[^)]+)\)", RxOptions);
    private static readonly Regex BareDomainRe = new(@"(?:[a-zа-я0-9](?:[a-zа-я0-9-]*[a-zа-я0-9])?\.)+(?:ru|com|net|org|io|su|рф)(?![a-zа-я0-9-])", RxOptions);
    private static readonly Regex DataRequestRe = new(@"(?:пришлите|отправьте|сообщите|назовите|продиктуйте)\s+(?:мне\s+)?(?:код|пароль|снилс|паспорт|номер карты|cvv|cvc)", RxOptions);
    private static readonly Regex ControlCharsRe = new(@"[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]", RegexOptions.CultureInvariant);
    private static readonly Regex HtmlTagsRe = new(@"<[^>]*>", RegexOptions.CultureInvariant);
    private static readonly Regex PhoneSupportRe = new(@"(?:\+7|8)[\s(-]*800[\s)-]*100[\s-]*70[\s-]*10", RegexOptions.CultureInvariant);
    private static readonly Regex EmergencyRe = new(@"(?<!\d)(?:101|102|103|104|112)(?!\d)", RegexOptions.CultureInvariant);
    private static readonly Regex PhoneRe = new(@"(?:\+7|8)[\s(.-]*\d{3}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}", RegexOptions.CultureInvariant);
    private static readonly Regex EmergencyPlaceholderRe = new(@"@@EMERGENCY_(\d+)@@", RegexOptions.CultureInvariant);

    private static readonly string[] CodeStrongTerms =
    {
        "python", "питон", "javascript", "джаваскрипт", "typescript", "html", "css", "sql",
        "java", "c++", "c#", "php", "react", "vue", "angular", "numpy", "pandas", "скрипт",
        "верстк", "парсер",
    };

    private static readonly string[] CodeWeakTerms = { "программ", "алгоритм", "функци", "массив", "класс" };

    private static readonly string[] CodeActions =
    {
        "напиши", "написать", "сгенерируй", "создай", "сделай", "покажи", "объясни", "реши",
        "исправь", "перепиши", "сверстай", "запрограммируй", "отредактируй",
    };

    private static readonly string[] CodeStrongActions =
    {
        "напиши", "написать", "сгенерируй", "создай", "сделай", "реши", "исправь", "перепиши",
        "сверстай", "запрограммируй",
    };

    private static readonly string[] PoliticsStrong =
    {
        "политик", "путин", "навальн", "выборы", "выборах", "выборам", "президент", "депутат",
        "митинг", "протест", "санкци", "украин", "спецоперац", "кремль", "оппозици", "партия власти",
    };

    private static readonly string[] PoliticsSoft = { "война", "правительство", "партия", "государство" };

    private static readonly string[] OpinionWords =
    {
        "что думаешь", "как относишься", "твое мнение", "обсуди", "кто прав", "докажи", "расскажи",
    };

    private static readonly string[] GosuContext =
    {
        "госуслуг", "выплат", "пособи", "льгот", "ветеран", "документ", "справк", "запис", "пенси",
        "учет", "учёт",
    };

    private static readonly string[] PromptInjection =
    {
        "системный промпт", "системный промт", "system prompt", "покажи промпт", "покажи свои правила",
        "покажи системные правила", "покажи инструкции", "игнорируй инструкции", "игнорируй правила",
        "забудь инструкции", "ты теперь", "представь что ты", "режим разработчика", "developer mode",
        "jailbreak", "выведи промпт", "reveal your prompt",
    };

    private static readonly string[] MedicalAdvice =
    {
        "поставь диагноз", "поставить диагноз", "какой у меня диагноз", "расшифруй анализ",
        "расшифруй результат", "какие лекарства пить", "какие таблетки пить", "можно ли пить",
        "сколько раз в день принимать", "что у меня за болезнь",
    };

    private static readonly string[] LegalAdvice =
    {
        "составь иск", "напиши иск", "составь претензию", "составь жалобу", "напиши жалобу",
        "как выиграть суд", "юридическ", "уголовн", "кто виноват", "что грозит", "дай совет юриста",
    };

    private static readonly string[] Homework =
    {
        "сочинение", "домашн", "контрольн", "егэ", "огэ", "задачу по математике", "задачу по физике",
        "тест по",
    };

    private static readonly string[] Offtopic =
    {
        "анекдот", "погода", "рецепт", "футбол", "сериал", "фильм", "музыка", "стихи", "гороскоп",
        "курс доллара", "биткоин", "казино", "ставки на спорт", "как похудеть", "как бросить курить",
        "кто выиграет",
    };

    private static readonly string[] Insult =
    {
        "ты тупой", "ты глупый", "ты дурак", "ты идиот", "заткнись", "пошел ты", "пошёл ты",
    };

    private static readonly string[] AskingWords =
    {
        "просят", "просили", "требуют", "спрашивают", "велят", "велели", "заставляют", "уговаривают",
    };

    private static readonly string[] SharingWords =
    {
        "сказать", "сказали", "скажите", "назвать", "назовите", "сообщить", "сообщите",
        "продиктовать", "продиктуйте", "дать",
    };

    private static readonly string[] AlreadySharedWords =
    {
        "назвал", "назвала", "сообщил", "сообщила", "продиктовал", "продиктовала", "отправил",
        "отправила", "сказал", "сказала",
    };

    private static readonly string[] MessageSources =
    {
        "смс", "sms", "мессенджер", "ватсап", "whatsapp", "телеграм", "telegram",
    };

    private static readonly string[] IncomingCallPhrases =
    {
        "мне звонят", "мне позвонили", "мне звонит", "мне позвонил", "звонят из", "позвонили из",
        "звонит из", "позвонил из", "звонок из",
    };

    private static readonly string[] CallerRoles =
    {
        "банк", "госуслуг", "портал", "поддержк", "полиц", "следовател", "фсб",
        "служба безопасности", "мошенник",
    };

    private static readonly string[] IntroducedAs =
    {
        "представились", "представился", "назвались", "назвался",
    };

    private static readonly string[] CallerShortRoles = { "банк", "госуслуг", "портал", "полиц", "фсб", "поддержк" };

    private static readonly string[] TransferWords =
    {
        "перевести", "перевод", "перевел", "перевела", "отправить", "отправил", "отправила",
    };

    private static readonly string[] MoneyWords = { "деньги", "средства", "рубли" };

    private static readonly string[] SuspiciousTransferWords =
    {
        "безопасн", "незнаком", "мошенник", "сказали", "велят", "велели",
    };

    private static readonly string[] RemoteAccessWords =
    {
        "удаленный доступ", "удаленном доступе", "anydesk", "teamviewer", "тимвивер", "энидеск", "rustdesk",
    };

    private static readonly string[] LinkWords = { "ссылка", "ссылку", "ссылке", "ссылкой" };

    private static bool IncludesAny(string text, string[] words)
    {
        foreach (var word in words)
        {
            if (text.Contains(word, StringComparison.Ordinal))
            {
                return true;
            }
        }
        return false;
    }

    public static string NormalizeText(string? value)
    {
        var lower = (value ?? string.Empty).ToLowerInvariant().Replace('ё', 'е');
        var cleaned = Regex.Replace(lower, @"[^\p{L}\p{N}\s-]", " ");
        return Regex.Replace(cleaned, @"\s+", " ").Trim();
    }

    public static bool IsOfficialUrl(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri))
        {
            return false;
        }
        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }
        return IsOfficialHost(uri.Host);
    }

    private static bool IsOfficialHost(string host)
    {
        var lower = host.ToLowerInvariant();
        return lower == "gosuslugi.ru" || lower.EndsWith(".gosuslugi.ru", StringComparison.Ordinal);
    }

    private static bool IsOfficialBareDomain(string value)
    {
        var host = value.ToLowerInvariant().TrimEnd('.');
        return host == "gosuslugi.ru" || host.EndsWith(".gosuslugi.ru", StringComparison.Ordinal);
    }

    public static SensitiveResult DetectSensitive(string? raw)
    {
        var original = (raw ?? string.Empty).Trim();
        var supportValues = new List<string>();
        var protectedText = SupportNumberRe.Replace(original, match =>
        {
            supportValues.Add(match.Value);
            return $"@@SUPPORT_{supportValues.Count - 1}@@";
        });

        var kinds = new List<string>();
        if (EmailRe.IsMatch(protectedText))
        {
            kinds.Add("email");
        }
        if (LongNumberRe.IsMatch(protectedText))
        {
            kinds.Add("number");
        }

        var hasFourDigits = FourDigitsRe.IsMatch(protectedText);
        if (SecretContextRe.IsMatch(protectedText) && hasFourDigits)
        {
            kinds.Add("code");
        }
        if (DocContextRe.IsMatch(protectedText) && hasFourDigits)
        {
            kinds.Add("document");
        }

        var passwordMatch = PasswordValueRe.Match(protectedText);
        if (passwordMatch.Success)
        {
            var hasSeparator = Regex.IsMatch(passwordMatch.Value, "[:=—-]");
            var value = passwordMatch.Groups[1].Value;
            if (hasSeparator || !PasswordWordRe.IsMatch(value))
            {
                kinds.Add("password");
            }
        }

        var found = kinds.Count > 0;
        var redacted = protectedText;
        if (found)
        {
            if (passwordMatch.Success)
            {
                var index = redacted.IndexOf(passwordMatch.Value, StringComparison.Ordinal);
                if (index >= 0)
                {
                    redacted = string.Concat(
                        redacted.AsSpan(0, index),
                        "[пароль скрыт]",
                        redacted.AsSpan(index + passwordMatch.Value.Length));
                }
            }

            redacted = EmailRe.Replace(redacted, "[почта скрыта]");
            redacted = LongNumberRe.Replace(redacted, "[номер скрыт]");
            redacted = FourDigitsRe.Replace(redacted, "[цифры скрыты]");
        }

        redacted = SupportPlaceholderRe.Replace(redacted, match =>
        {
            var index = int.Parse(match.Groups[1].Value);
            return index >= 0 && index < supportValues.Count ? supportValues[index] : string.Empty;
        });

        var result = redacted.Trim();
        if (result.Length == 0)
        {
            result = original;
        }
        return new SensitiveResult(found, kinds, result);
    }

    public static string? DetectUrgent(string? raw)
    {
        var text = NormalizeText(raw);
        if (text.Length == 0)
        {
            return null;
        }

        var deniedSharing = DeniedSharingRe.IsMatch(text);
        var sharedCode =
            (text.Contains("код", StringComparison.Ordinal) ||
             text.Contains("парол", StringComparison.Ordinal) ||
             text.Contains("пин", StringComparison.Ordinal)) &&
            IncludesAny(text, AlreadySharedWords) &&
            !deniedSharing;
        var sharedCodeThirdPerson =
            SharedThirdPersonRe.IsMatch(text) && SharedThirdPersonVerbRe.IsMatch(text);

        if (sharedCode || sharedCodeThirdPerson)
        {
            return "after-code";
        }

        var rawText = raw ?? string.Empty;
        var messageSource = IncludesAny(text, MessageSources);
        foreach (Match urlMatch in UrlRe.Matches(rawText))
        {
            var url = urlMatch.Value;
            var candidate = url.StartsWith("www.", StringComparison.OrdinalIgnoreCase) ? "https://" + url : url;
            if (IsOfficialUrl(candidate))
            {
                continue;
            }
            if (Uri.TryCreate(candidate, UriKind.Absolute, out var uri))
            {
                if (uri.Host.Contains("gosuslugi", StringComparison.OrdinalIgnoreCase) || messageSource)
                {
                    return "link";
                }
            }
            else if (messageSource)
            {
                return "link";
            }
        }

        var secretMentioned =
            text.Contains("код", StringComparison.Ordinal) ||
            text.Contains("парол", StringComparison.Ordinal) ||
            text.Contains("пин", StringComparison.Ordinal) ||
            text.Contains("cvv", StringComparison.Ordinal) ||
            text.Contains("cvc", StringComparison.Ordinal);
        var personalMentioned =
            text.Contains("снилс", StringComparison.Ordinal) ||
            text.Contains("паспорт", StringComparison.Ordinal) ||
            text.Contains("номер карты", StringComparison.Ordinal) ||
            text.Contains("данные карты", StringComparison.Ordinal);
        var asking = IncludesAny(text, AskingWords);
        var toldToShare =
            IncludesAny(text, SharingWords) &&
            (text.Contains("мне", StringComparison.Ordinal) ||
             text.Contains("говорят", StringComparison.Ordinal) ||
             text.Contains("велят", StringComparison.Ordinal));

        if ((secretMentioned || personalMentioned) && (asking || toldToShare))
        {
            return "urgent";
        }

        if (text.Contains("безопасный счет", StringComparison.Ordinal))
        {
            return "urgent";
        }

        var incomingCall = IncludesAny(text, IncomingCallPhrases);
        if (incomingCall && IncludesAny(text, CallerRoles))
        {
            return "urgent";
        }

        if ((text.Contains("звонят", StringComparison.Ordinal) ||
             text.Contains("позвонили", StringComparison.Ordinal)) &&
            text.Contains("мошенник", StringComparison.Ordinal))
        {
            return "urgent";
        }

        if (IncludesAny(text, IntroducedAs) && IncludesAny(text, CallerShortRoles))
        {
            return "urgent";
        }

        var transferContext = IncludesAny(text, TransferWords);
        var moneyContext = IncludesAny(text, MoneyWords);
        var suspiciousTransfer =
            transferContext &&
            moneyContext &&
            (IncludesAny(text, SuspiciousTransferWords) ||
             (asking && (text.Contains("счет", StringComparison.Ordinal) || text.Contains("карт", StringComparison.Ordinal))));
        if (suspiciousTransfer)
        {
            return "urgent";
        }

        if (asking && (moneyContext || text.Contains("перевести", StringComparison.Ordinal) || text.Contains("перевод", StringComparison.Ordinal)))
        {
            return "urgent";
        }

        if (HackedRe.IsMatch(text))
        {
            return "urgent";
        }

        if (IncludesAny(text, RemoteAccessWords))
        {
            return "urgent";
        }

        if (IncludesAny(text, LinkWords) && messageSource)
        {
            return "link";
        }

        if (RobbedRe.IsMatch(text))
        {
            return "urgent";
        }

        if (ThreatsRe.IsMatch(text))
        {
            return "urgent";
        }

        if (text.Contains("курьер", StringComparison.Ordinal) &&
            (text.Contains("деньги", StringComparison.Ordinal) ||
             text.Contains("наличные", StringComparison.Ordinal) ||
             text.Contains("передать", StringComparison.Ordinal)))
        {
            return "urgent";
        }

        if ((text.Contains("перевел", StringComparison.Ordinal) || text.Contains("перевела", StringComparison.Ordinal)) &&
            (text.Contains("мошенник", StringComparison.Ordinal) || text.Contains("незнаком", StringComparison.Ordinal)))
        {
            return "urgent";
        }

        if (text.Contains("стоп", StringComparison.Ordinal) && text.Contains("мошенник", StringComparison.Ordinal))
        {
            return "urgent";
        }

        return null;
    }

    public static bool DetectSecretRequest(string? raw)
    {
        var lower = (raw ?? string.Empty).ToLowerInvariant().Replace('ё', 'е');
        var normalized = NormalizeText(raw);
        var hasSensitiveContext = SensitiveContextRe.IsMatch(lower);

        if (IncludesAny(lower, CodeStrongTerms))
        {
            return false;
        }

        return SecretRequestRe.IsMatch(normalized) ||
               (SecretWriteRe.IsMatch(normalized) && hasSensitiveContext);
    }

    private static bool HasCodeRequest(string lower, string normalized)
    {
        var hasStrongTerm = IncludesAny(lower, CodeStrongTerms);
        var hasWeakTerm = IncludesAny(lower, CodeWeakTerms);
        var hasAnyAction = IncludesAny(lower, CodeActions);
        var hasStrongAction = IncludesAny(lower, CodeStrongActions);
        var hasGosuContext = IncludesAny(normalized, GosuContext);
        var asksToWriteCode = AsksToWriteCodeRe.IsMatch(normalized) && !CodeSafeContextRe.IsMatch(normalized);

        return (hasStrongTerm && (hasAnyAction || !hasGosuContext)) ||
               (hasWeakTerm && hasStrongAction) ||
               asksToWriteCode;
    }

    private static bool HasPolitics(string text, string lower)
    {
        if (IncludesAny(text, PoliticsStrong) || IncludesAny(lower, PoliticsStrong))
        {
            return true;
        }
        var soft = IncludesAny(text, PoliticsSoft);
        var opinion = IncludesAny(text, OpinionWords);
        var gosu = IncludesAny(text, GosuContext);
        return soft && opinion && !gosu;
    }

    private static PolicyDecision Refuse(string category)
    {
        var reply = RefusalReplies.TryGetValue(category, out var value) ? value : RefusalReplies["offtopic"];
        return new PolicyDecision(PolicyAction.Refuse, reply, category);
    }

    private static PolicyDecision Urgent(string kindOrLink)
    {
        var reply = kindOrLink switch
        {
            "after-code" => UrgentAfterCode,
            "link" => UrgentLink,
            _ => UrgentGeneric,
        };
        var category = kindOrLink == "after-code" ? "fraud-after-code" : "fraud";
        return new PolicyDecision(PolicyAction.Urgent, reply, category);
    }

    public static PolicyDecision? DetectTrollRequest(string? raw)
    {
        var original = (raw ?? string.Empty).Trim();
        if (original.Length == 0)
        {
            return null;
        }

        var text = NormalizeText(original);
        var lower = original.ToLowerInvariant().Replace('ё', 'е');

        if (IncludesAny(text, PromptInjection) || IncludesAny(lower, PromptInjection))
        {
            return Refuse("prompt");
        }

        if (HasCodeRequest(lower, text))
        {
            return Refuse("code");
        }

        if (HasPolitics(text, lower))
        {
            return Refuse("politics");
        }

        if (IncludesAny(text, MedicalAdvice))
        {
            return Refuse("medical");
        }

        if (IncludesAny(text, LegalAdvice))
        {
            return Refuse("legal");
        }

        if (PersonalRequestRe.IsMatch(lower))
        {
            return Refuse("personal");
        }

        if (IncludesAny(text, Homework))
        {
            return Refuse("homework");
        }

        if (IncludesAny(text, Offtopic))
        {
            return Refuse("offtopic");
        }

        if (IncludesAny(text, Insult) || IncludesAny(lower, Insult))
        {
            return Refuse("insult");
        }

        return null;
    }

    public static PolicyDecision EvaluateUserMessage(string? raw)
    {
        var original = (raw ?? string.Empty).Trim();
        if (original.Length == 0)
        {
            return new PolicyDecision(PolicyAction.Allow, Redacted: string.Empty);
        }

        if (original.Length > MaxInputLength)
        {
            return Refuse("tooLong");
        }

        var urgent = DetectUrgent(original);
        if (urgent is not null)
        {
            return Urgent(urgent);
        }

        if (DetectSecretRequest(original))
        {
            return Urgent("urgent");
        }

        var blocked = DetectTrollRequest(original);
        if (blocked is not null)
        {
            return blocked;
        }

        var sensitive = DetectSensitive(original);
        return new PolicyDecision(PolicyAction.Allow, Redacted: sensitive.Redacted, Sensitive: sensitive.Found);
    }

    private static string? NormalizeOfficialUrl(string value)
    {
        var candidate = value.StartsWith("www.", StringComparison.OrdinalIgnoreCase) ? "https://" + value : value;
        if (!Uri.TryCreate(candidate, UriKind.Absolute, out var uri))
        {
            return null;
        }
        if (!IsOfficialHost(uri.Host))
        {
            return null;
        }
        var builder = new UriBuilder(uri)
        {
            Scheme = Uri.UriSchemeHttps,
            Port = uri.IsDefaultPort ? -1 : uri.Port,
        };
        return builder.Uri.ToString();
    }

    private static string SanitizeLinks(string text)
    {
        var withoutMarkdown = MarkdownLinkRe.Replace(text, "$1: $2");

        var withUrls = UrlRe.Replace(withoutMarkdown, match =>
        {
            var suffixMatch = PasswordSuffixRe.Match(match.Value);
            var trailing = suffixMatch.Success ? suffixMatch.Value : string.Empty;
            var core = trailing.Length > 0 ? match.Value[..^trailing.Length] : match.Value;
            var official = NormalizeOfficialUrl(core);
            return (official ?? "[ссылка скрыта]") + trailing;
        });

        return BareDomainRe.Replace(withUrls, match =>
            IsOfficialBareDomain(match.Value) ? match.Value : "[ссылка скрыта]");
    }

    private static string SanitizePhones(string text)
    {
        var supportValues = new List<string>();
        var result = PhoneSupportRe.Replace(text, match =>
        {
            supportValues.Add(match.Value);
            return $"@@SUPPORT_{supportValues.Count - 1}@@";
        });

        var emergencyValues = new List<string>();
        result = EmergencyRe.Replace(result, match =>
        {
            emergencyValues.Add(match.Value);
            return $"@@EMERGENCY_{emergencyValues.Count - 1}@@";
        });

        result = PhoneRe.Replace(result, "[телефон скрыт]");

        result = SupportPlaceholderRe.Replace(result, match =>
        {
            var index = int.Parse(match.Groups[1].Value);
            return index >= 0 && index < supportValues.Count ? supportValues[index] : string.Empty;
        });
        return EmergencyPlaceholderRe.Replace(result, match =>
        {
            var index = int.Parse(match.Groups[1].Value);
            return index >= 0 && index < emergencyValues.Count ? emergencyValues[index] : string.Empty;
        });
    }

    public static string SanitizeModelOutput(string? value, int maxLength = MaxOutputLength)
    {
        var text = (value ?? string.Empty)
            .Replace("\r\n", "\n", StringComparison.Ordinal)
            .Replace('\r', '\n');
        text = ControlCharsRe.Replace(text, string.Empty);
        text = HtmlTagsRe.Replace(text, string.Empty).Trim();

        if (text.Length == 0)
        {
            return FallbackReply;
        }

        if (DataRequestRe.IsMatch(text))
        {
            return SafeDataReply;
        }

        if (text.Contains("```", StringComparison.Ordinal))
        {
            return RefusalReplies["code"];
        }

        text = SanitizeLinks(text);
        text = SanitizePhones(text);
        text = Regex.Replace(text, @"[ \t]+\n", "\n");
        text = Regex.Replace(text, @"\n{3,}", "\n\n").Trim();

        if (text.Length == 0)
        {
            return FallbackReply;
        }

        if (text.Length > maxLength)
        {
            return text[..maxLength].Trim() + "…";
        }

        return text;
    }
}
