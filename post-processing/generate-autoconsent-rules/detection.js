const {
    checkHeuristicPatterns: matchHeuristicPatterns,
    classifyButtonTextRegex,
    cleanButtonText,
} = require('@duckduckgo/autoconsent/heuristics');
const { DEFAULT_MAX_CHARS, frameExcerpt } = require('./frame-excerpt');

/**
 * @param {string} allText
 * @param {'popup' | 'page'} [input] what the text is; popup exclusions (age gates, legal agreements) apply only to 'popup'
 * @returns {boolean}
 */
function checkHeuristicPatterns(allText, input) {
    return matchHeuristicPatterns(allText, input).patterns.length > 0;
}

/**
 * Regex detector for popup candidate text (popup level). The text is trimmed, as in classifyPopup.
 * @param {string} text
 * @returns {boolean}
 */
function classifyPopupTextRegex(text) {
    return checkHeuristicPatterns(text.trim(), 'popup');
}

/**
 * Regex detector for full frame text (frame level). Frame text is a whole document's innerText,
 * so it uses the 'page' input, as autoconsent's own page-level detection does.
 * @param {string} text
 * @returns {boolean}
 */
function classifyFrameTextRegex(text) {
    return checkHeuristicPatterns(text, 'page');
}

/**
 * Frames that are not classified at all: iframes without buttons are usually utility frames that cause false positives.
 * @param {{cleanedText?: string, isTop: boolean, buttons: unknown[]}} frameContext
 * @returns {boolean}
 */
function shouldClassifyFrame(frameContext) {
    return Boolean(frameContext.cleanedText) && (frameContext.isTop || frameContext.buttons.length > 0);
}

/**
 * @param {string} buttonText
 * @returns {boolean}
 */
function isRejectButton(buttonText) {
    return classifyButtonTextRegex(buttonText) === 'reject';
}

const POPUP_LLM_PROMPT = `You classify the text of one on-screen web page element (a fixed or sticky overlay, banner or dialog). Decide whether it is a cookie or tracking consent notice: an element that tells the user about cookies, tracking or personal data processing and lets them accept, refuse, manage or acknowledge it.

Answer true for, in any language and even without the word "cookie":
- cookie banners and consent dialogs, including short or purely informational notices ("This site uses cookies. OK", "we only use necessary cookies", "no consent is needed") with only an OK, Close, ✕, "Learn more" or no button;
- notices that combine cookies or tracking with terms of use ("We use cookies and similar technologies. By continuing you accept our terms and cookie policy. Accept | Decline");
- IAB TCF and similar dialogs ("we and our N partners", "vendors", "legitimate interest", "store and/or access information on a device");
- consent-or-subscribe walls, and open consent preference or opt-out panels;
- the consent buttons of a dialog captured without its text ("Accept all | Reject all | Manage cookies", "Agree and continue", "Zustimmen und weiter");
- US privacy notices: "Do Not Sell or Share My Personal Information" or opt-out notices, and "By continuing you agree to our Privacy Policy" with an agree button or a privacy options link.

Answer false for:
- age gates: the element asks the user to confirm their age (Enter/Leave, "I am 18+", Yes/No), even if it also mentions or accepts cookies;
- a single cookie settings button, link, icon or heading with no notice text ("Cookie settings", "Manage consent", "Your Privacy Choices", "Paramètres cookies", "Impostazioni dei cookie");
- a lone generic button or word that isn't about consent ("Close", "OK", "Search");
- agreements to terms of use or service that don't mention cookies or tracking ("Please accept our updated terms of service to continue");
- placeholders for blocked embedded content (video, map, chatbot, captcha) that ask to accept cookies to load it, and chat widgets;
- newsletter, signup and login forms, error and bot-check pages, notification or location prompts, headers, menus, footers and lists of legal links.

Examples:
- "We use cookies to improve your experience. Accept | Settings" → true
- "Wir setzen nur technisch notwendige Cookies ein, eine Einwilligung ist nicht erforderlich. Schließen" → true
- "Este sitio utiliza cookies de análisis. Vale" → true
- "Als u verder gaat, gaat u akkoord met ons privacybeleid. Akkoord" → true
- "We respect your privacy. See our privacy policy, or manage your privacy options here." → true
- "This site is for adults only and uses cookies. I am 18+ – Enter | Leave" → false
- "Gérer les cookies" → false
- "Read and accept our terms of service to create your account. Accept" → false
`;

const FRAME_LLM_PROMPT = `
You are an expert in web application user interfaces. You are given a text extracted from an HTML page. Your task is to determine whether this page contains a cookie popup.

A "cookie popup", also known as "consent management dialog", is a notification that informs users about the use of cookies (or other storage technologies), and seeks their consent. It typically includes information about cookies, consent options, privacy policy links, and action buttons.

While cookie popups are primarily focused on obtaining consent for the use of cookies, they often encompass broader data privacy and tracking practices. Therefore, cookie popups may also include information about:
- other tracking technologies: popups may address other tracking technologies such as web beacons, pixels, and local storage that websites use to collect data about user behavior.
- data collection and usage: the popups may provide information about what types of data are collected, how it is used, and with whom it is shared, extending beyond just cookies.
- consent for other technologies: some popups may also seek consent for other technologies that involve data processing, such as analytics tools, advertising networks, and social media plugins.
- user preferences: they often allow users to manage their preferences regarding different types of data collection and processing activities.

Note: If the provided text contains only code, it indicates the problem with data collection. Do not classify such cases as cookie popups.

The text is the whole visible text of a page or iframe, so the notice may appear anywhere, often as a separate block at the very end, after the footer. Consent dialogs that never say "cookie" count too, for example "[site] asks for your consent to use your personal data to: personalised advertising and content... Consent | Do not consent | Manage options" or "We and our partners store and/or access information on a device".

A cookie notice counts even when it has no buttons: a notice saying that the site uses cookies and that using it means agreeing to them, with at most a link to read more or a close mark, standing on its own at the top of the page before the site's content, is a cookie popup. So is a US privacy notice that explains how the site shares personal data with partners and offers to opt out of its sale or sharing.

A single cookie sentence inside the page footer, next to the copyright and legal links and without its own button, is not a cookie popup. Neither are privacy links in a footer or menu, such as a "Do Not Sell or Share My Personal Information" link or a cookie settings link.

An age verification or adults-only notice is not a cookie popup, even when it also mentions cookies or says that entering the site accepts them.

Consent platforms often keep a hidden template in the page, so its heading is in the text even when no notice is showing. Text that only names a consent platform or describes its preference center in general terms (for example a template title followed by a generic line about customizing privacy options), without the site's own notice about cookies or data use and without consent choices, is not a cookie popup.

Examples of cookie popup text:
- "This site uses cookies to improve your experience. By continuing to use our site, you agree to our cookie policy."
- "We and our partners process data to provide and improve our services, including advertising and personalized content. This may include data from other companies and the public. [Accept All] [Reject All] [Show Purposes]"

Examples of NON-cookie popup text:
- "This site is for adults only. By pressing continue, you confirm that you are at least 18 years old."
- "Help Contact Pricing Company Jobs Research Program Sitemap Privacy Settings Legal Notice Cookie Policy"
- "Would you like to enable notifications to stay up to date?"
- "function rn(){return"EU"===tn()}var on={};return{require:o,getLookUpTable:c,getListOfCookiesForDeletion:a,getGDPRFlag:g,getGDPRConsent:f,getGDPRConsentString:l,isCouplingMode:s"
    `;

/**
 * The classifiers use OpenAI's Decisions API (POST /v1/decisions): it answers predicate and choice questions about the
 * input with probabilities instead of generating text, and doesn't charge output tokens.
 * https://developers.openai.com/api/docs/guides/decisions
 */
const LLM_API = 'decisions';
// gpt-6-luna is the only model the Decisions API supports
const POPUP_LLM_MODEL = 'gpt-6-luna';
const FRAME_LLM_MODEL = 'gpt-6-luna';
const BUTTON_LLM_MODEL = 'gpt-6-luna';
// a predicate answer is a probability; at or above this the classifiers report true ("more likely than not", as the
// earlier boolean answers were)
const DECISION_THRESHOLD = 0.5;
// frame texts longer than this go to the frame LLM as an excerpt (frameExcerpt), which keeps consent notices and drops
// the rest of a long page
const FRAME_LLM_EXCERPT = DEFAULT_MAX_CHARS;

// the questions asked about the input; the system prompt (sent as a developer message) defines the terms
const POPUP_LLM_QUESTION = 'Is this element a cookie or tracking consent notice, as defined in the developer message?';
const FRAME_LLM_QUESTION = 'Does this page contain a cookie popup, as defined in the developer message?';
const CATEGORY_QUESTION =
    'What kind of element is this? For a whole page, name the most consent-like thing showing on it (no_notice if there is none).';

/**
 * Element categories for `withCategory`: what kind of element (or, for a page, the most consent-like thing showing) the
 * model saw. The first group are consent notices, the second aren't.
 */
const CONSENT_CATEGORIES = {
    notice: ['cmp_banner', 'tcf_dialog', 'pay_or_consent', 'notice_only', 'preferences_panel', 'us_privacy_notice', 'ad_choices_notice'],
    other: [
        'no_notice',
        'age_gate',
        'tos_login',
        'footer_copy',
        'hidden_panel',
        'consent_revisit_button',
        'newsletter_or_promo',
        'notification_prompt',
        'site_header_or_nav',
        'chat_or_support_widget',
        'media_or_ad',
        'bot_check_or_error',
        'code_or_garbage',
        'other',
    ],
};

/**
 * @typedef {import('openai').OpenAI.Decision} Decision
 * @typedef {Decision['answers'][number]} DecisionAnswer
 * @typedef {import('openai').OpenAI.DecisionCreateParams['questions'][number]} DecisionQuestion
 */

/**
 * One Decisions API call. The system prompt goes first as a developer message with a cache breakpoint at its end, so
 * calls that share it can reuse it from the prompt cache (once it is at least 1,024 tokens); the varying text follows.
 * @param {import('openai').OpenAI} openai
 * @param {{model: string, systemPrompt: string, text: string, questions: DecisionQuestion[], cacheKey: string}} request
 * @returns {Promise<Decision>}
 */
function decide(openai, { model, systemPrompt, text, questions, cacheKey }) {
    return openai.decisions.create({
        model,
        input: [
            {
                role: 'developer',
                content: [{ type: 'input_text', text: systemPrompt, prompt_cache_breakpoint: { mode: 'explicit' } }],
            },
            { role: 'user', content: text },
        ],
        questions,
        prompt_cache_key: cacheKey,
    });
}

/**
 * The answer to the question with this name. A refusal comes back as null; a missing answer is an error.
 * @template {DecisionAnswer['type']} T
 * @param {Decision} decision
 * @param {string} name
 * @param {T} type
 * @returns {Extract<DecisionAnswer, {type: T}> | null}
 */
function answerTo(decision, name, type) {
    const answer = decision.answers?.find((a) => a.name === name);
    if (!answer) {
        throw new Error(`Decisions API returned no answer to ${name}`);
    }
    if (answer.type === 'refusal') {
        return null;
    }
    if (answer.type !== type) {
        throw new Error(`Decisions API answered ${name} with a ${answer.type}, not a ${type}`);
    }
    return /** @type {Extract<DecisionAnswer, {type: T}>} */ (answer);
}

/**
 * @typedef {Object} LLMResult
 * @property {boolean} isCookieConsentNotice
 * @property {number | null} probability the predicate's probability, null if the model refused (reported as false)
 * @property {string} [category] with `withCategory`: the most likely CONSENT_CATEGORIES category
 */

/**
 * @typedef {Object} LLMClassifierOptions
 * @property {string} [model] OpenAI model name (the Decisions API supports gpt-6-luna only)
 * @property {string} [systemPrompt] sent as the developer message
 * @property {string} [question] the predicate question's instructions
 * @property {number} [threshold] probability at or above which the answer is true, DECISION_THRESHOLD by default
 * @property {boolean} [throwOnError] rethrow API errors instead of returning false
 * @property {boolean} [withCategory] also ask for a CONSENT_CATEGORIES category
 * @property {(result: LLMResult) => void} [onResult] receives the answer
 */

/**
 * @param {import('openai').OpenAI} openai
 * @param {string} text
 * @param {Required<Pick<LLMClassifierOptions, 'model' | 'systemPrompt' | 'question'>> & LLMClassifierOptions & {cacheKey: string}} options
 * @returns {Promise<boolean>}
 */
async function checkLLM(
    openai,
    text,
    { model, systemPrompt, question, cacheKey, threshold = DECISION_THRESHOLD, throwOnError = false, withCategory = false, onResult },
) {
    try {
        /** @type {DecisionQuestion[]} */
        const questions = [{ type: 'predicate', name: 'isCookieConsentNotice', instructions: question }];
        if (withCategory) {
            questions.push({
                type: 'choice',
                name: 'category',
                instructions: CATEGORY_QUESTION,
                choices: [...CONSENT_CATEGORIES.notice, ...CONSENT_CATEGORIES.other].map((value) => ({ value })),
            });
        }
        const decision = await decide(openai, { model, systemPrompt, text, questions, cacheKey });
        const probability = answerTo(decision, 'isCookieConsentNotice', 'predicate')?.probability ?? null;
        /** @type {LLMResult} */
        const result = { isCookieConsentNotice: probability !== null && probability >= threshold, probability };
        if (withCategory) {
            const category = answerTo(decision, 'category', 'choice')?.choice;
            // the choices are strings, so the answer is one
            if (typeof category === 'string') {
                result.category = category;
            }
        }
        onResult?.(result);
        return result.isCookieConsentNotice;
    } catch (error) {
        if (throwOnError) {
            throw error;
        }
        console.error('Error classifying candidate:', error);
    }

    return false;
}

const MAX_LLM_BUTTONS = 10;
const MAX_LLM_BUTTON_CHARS = 80;

/**
 * Popup LLM input: the trimmed popup text, followed by the popup's button texts when given, so the model can see which
 * actions the element offers (an age confirmation, a lone settings button, consent choices).
 * @param {string} text
 * @param {{text: string}[]} [buttons]
 * @returns {string}
 */
function popupLLMInput(text, buttons) {
    const trimmed = text.trim();
    const labels = [
        ...new Set((buttons || []).map((b) => b.text.replace(/\s+/g, ' ').trim().slice(0, MAX_LLM_BUTTON_CHARS)).filter(Boolean)),
    ].slice(0, MAX_LLM_BUTTONS);
    return labels.length ? `${trimmed}\n\nButtons: ${labels.map((l) => `[${l}]`).join(' ')}` : trimmed;
}

/**
 * LLM detector for popup candidate text (popup level). The text is trimmed, as in classifyPopup.
 * @param {import('openai').OpenAI} openai
 * @param {string} text
 * @param {LLMClassifierOptions & {buttons?: {text: string}[]}} [options] `buttons` appends the popup's button texts to the input
 * @returns {Promise<boolean>}
 */
function classifyPopupTextLLM(openai, text, options = {}) {
    const { buttons, ...llmOptions } = options;
    return checkLLM(openai, popupLLMInput(text, buttons), {
        model: POPUP_LLM_MODEL,
        systemPrompt: POPUP_LLM_PROMPT,
        question: POPUP_LLM_QUESTION,
        cacheKey: 'cpm-popup',
        ...llmOptions,
    });
}

/**
 * LLM detector for full frame text (frame level).
 * @param {import('openai').OpenAI} openai
 * @param {string} text
 * @param {LLMClassifierOptions & {excerpt?: number}} [options] `excerpt` sends texts longer than that many characters as
 *   an excerpt (frameExcerpt); defaults to FRAME_LLM_EXCERPT, 0 sends the whole text
 * @returns {Promise<boolean>}
 */
function classifyFrameTextLLM(openai, text, options = {}) {
    const { excerpt = FRAME_LLM_EXCERPT, ...llmOptions } = options;
    const input = excerpt ? frameExcerpt(text, excerpt) : text;
    return checkLLM(openai, input, {
        model: FRAME_LLM_MODEL,
        systemPrompt: FRAME_LLM_PROMPT,
        question: FRAME_LLM_QUESTION,
        cacheKey: 'cpm-frame',
        ...llmOptions,
    });
}

/** @type {Map<string, ButtonClassification>} */
const buttonClassificationCache = new Map();

/** @type {ButtonClassification[]} */
const BUTTON_CATEGORIES = ['settings', 'accept', 'reject', 'acknowledge', 'other'];

/**
 * @param {import('openai').OpenAI} openai
 * @param {string} buttonText
 * @returns {Promise<ButtonClassification>}
 */
async function classifyButtonTextLLM(openai, buttonText) {
    const cleaned = cleanButtonText(buttonText);
    if (cleaned.length > 200) {
        return 'other';
    }

    const cached = buttonClassificationCache.get(cleaned);
    if (cached) {
        return cached;
    }

    const systemPrompt = `
You are an expert in web application user interfaces.

You will be given the text of a button found on a cookie consent popup. Classify it
into exactly one of the following categories:

- settings: opens further customization of COOKIE or CONSENT preferences specifically (e.g. "Cookie Settings",
  "Manage preferences", "Preferences", "Customize", "More options", "Manage cookies", "Show details"). Buttons that open other site settings (accessibility, language, etc.) are "other".
- accept: explicitly accepts cookies, permits/allows consent, or signals agreement to something (e.g. "Accept
  all", "I agree", "Allow all cookies", "Allow selection"). The language must reference agreement,
  acceptance, or permitting — not just dismissal.
- reject: rejects cookies or opts out, including accepting only minimal/essential
  cookies and data-sale opt-outs (e.g. "Reject all", "Essential only", "Do not sell my personal information", "opt out").
- acknowledge: dismisses the notice with neutral language that does not explicitly
  reference accepting or rejecting (e.g. "OK", "Got it", "Close", "Dismiss", "Continue",
  "I understand", "×", "confirm my choices").
- other: none of the above (e.g. links to Privacy Policy, Impressum, or other
  informational content). Additionally, anything including payments or subscriptions, age checks, or
  language that suggests that the user would not be able to continue if they click this button, should be classified as other.

Rules:
- IMPORTANT: If a button accepts ONLY necessary, essential, required, or strictly
    necessary cookies (even if the word "accept" appears), classify as reject.
    Examples: "Strictly necessary", "Essentials", "Required", "Accept necessary cookies",
    "Accept essential only", "Notwendige Cookies akzeptieren" → reject
- IMPORTANT: "Do not sell", opt-out, decline, or disagree refusing consent → reject.
- IMPORTANT: Distinguish "confirm/apply a selection" from "open customization":
    - accept: confirms, saves, or applies the user's current or pre-selected consent choices
      (e.g. "Allow selection", "Accept selected", "zezwól na wybór", "zezwól na wybrane",
      "permitir la selección", "akceptuj wybrane").
    - settings: opens a UI to review, change, or make choices (e.g. "Customize", "Manage preferences",
      "Let me choose", "dostosuj wybór", "pozwól mi wybrać", "Show details").
    Verbs like allow/permit/accept + selection/selected → accept.
    Verbs like customize/manage/adjust/let me choose/show → settings.
    Apply these rules regardless of language.
- Only classify buttons that fit unabiguously into one of the categories, otherwise classify as other.
- If the text contains a negation indicating refusal (e.g. "continue without
  accepting"), classify as reject.
- Standalone Close, Dismiss, ×, or x, and close/dismiss of cookie banners or notices in any language → acknowledge, not other.
- If a button could fit multiple categories, prefer in this order:
  reject > accept > settings > acknowledge > other.
- The button text may be in any language — apply the same rules regardless.
- Short affirmatives that imply agreement ("yes", "yeah") → accept, not acknowledge.
  "acknowledge" is for neutral dismissals that make no reference to agreement.
- If the button text contains a qualifier that makes it clearly unrelated to cookies
  or consent (e.g. "ad", "advertisement", "video", "newsletter"), classify as other,
  regardless of the action word.
- "Cancel" → other. It cancels an action within a dialog, not a consent decision.

Examples:
"Cookie Settings", "Manage preferences", "Customize", "dostosuj wybór", "pozwól mi wybrać" → settings
"Accept all", "I agree", "Allow cookies", "Allow selection", "Akzeptieren", "zezwól na wybór", "permitir la selección" → accept
"Reject all", "Essential only", "Ablehnen", "Do not sell my personal information", "opt out", "disagree and close" → reject
"OK", "Got it", "I understand", "×", "Close", "Dismiss", "cerrar", "zamknij", "confirm my choices", "Close cookie notice", "Continue" → acknowledge
"Privacy Policy", "Cookie-Richtlinie", "Impressum", "Learn more", "close ad", "Cancel" → other
    `;

    try {
        const decision = await decide(openai, {
            model: BUTTON_LLM_MODEL,
            systemPrompt,
            text: `"${cleaned}"`,
            questions: [
                {
                    type: 'choice',
                    name: 'classification',
                    instructions: 'Which category does this button belong to, following the rules in the developer message?',
                    choices: BUTTON_CATEGORIES.map((value) => ({ value })),
                },
            ],
            cacheKey: 'cpm-button',
        });

        const choice = answerTo(decision, 'classification', 'choice')?.choice;
        const classification = BUTTON_CATEGORIES.find((c) => c === choice) ?? 'other';
        buttonClassificationCache.set(cleaned, classification);
        return classification;
    } catch (error) {
        console.error('Error classifying button text:', error);
    }

    buttonClassificationCache.set(cleaned, 'other');
    return 'other';
}

/**
 * @param {import('./types').ButtonData[]} buttons
 * @returns {{rejectButtons: import('./types').ButtonData[], otherButtons: import('./types').ButtonData[]}}
 */
function classifyButtons(buttons) {
    const rejectButtons = [];
    const otherButtons = [];
    for (const button of buttons) {
        if (isRejectButton(button.text)) {
            rejectButtons.push(button);
        } else {
            otherButtons.push(button);
        }
    }
    return {
        rejectButtons,
        otherButtons,
    };
}

/**
 * @param {import('./types').ButtonData[]} buttons
 * @param {import('openai').OpenAI} openai
 * @returns {Promise<import('./types').ButtonData[]>}
 */
async function labelButtons(buttons, openai) {
    /** @type {import('./types').ButtonData[]} */
    const labelledButtons = [];
    for (const button of buttons) {
        const llmClassification = await classifyButtonTextLLM(openai, button.text);
        const regexClassification = classifyButtonTextRegex(button.text);
        labelledButtons.push({ ...button, llmClassification, regexClassification });
    }
    return labelledButtons;
}

/**
 * Run popup through LLM and regex to determine if it's a cookie popup and identify reject buttons.
 * @param {import('./types').PopupData} popup
 * @param {import('openai').OpenAI} openai
 * @returns {Promise<PopupClassificationResult>}
 */
async function classifyPopup(popup, openai) {
    const popupText = popup.text?.trim();
    let regexMatch = false;
    let llmMatch = false;
    if (popupText) {
        regexMatch = classifyPopupTextRegex(popupText);
        llmMatch = await classifyPopupTextLLM(openai, popupText);
    }
    // only label buttons if the popup is considered a cookie popup by regex or LLM
    const buttons = regexMatch || llmMatch ? await labelButtons(popup.buttons, openai) : popup.buttons;
    const { rejectButtons, otherButtons } = classifyButtons(buttons);

    return {
        llmMatch,
        regexMatch,
        rejectButtons,
        otherButtons,
    };
}

/**
 * @typedef {import('@duckduckgo/autoconsent/heuristics').ButtonRegexClassification} ButtonClassification
 */

/**
 * @typedef {Object} PopupClassificationResult
 * @property {boolean} llmMatch
 * @property {boolean} regexMatch
 * @property {import('./types').ButtonData[]} rejectButtons
 * @property {import('./types').ButtonData[]} otherButtons
 */

module.exports = {
    BUTTON_LLM_MODEL,
    CONSENT_CATEGORIES,
    DECISION_THRESHOLD,
    FRAME_LLM_EXCERPT,
    FRAME_LLM_MODEL,
    FRAME_LLM_PROMPT,
    FRAME_LLM_QUESTION,
    LLM_API,
    POPUP_LLM_MODEL,
    POPUP_LLM_PROMPT,
    POPUP_LLM_QUESTION,
    classifyButtons,
    classifyPopup,
    classifyFrameTextLLM,
    classifyFrameTextRegex,
    classifyPopupTextLLM,
    classifyPopupTextRegex,
    frameExcerpt,
    popupLLMInput,
    shouldClassifyFrame,
    checkHeuristicPatterns,
    classifyButtonTextRegex,
    classifyButtonTextLLM,
    cleanButtonText,
    isRejectButton,
};
