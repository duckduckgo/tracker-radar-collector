/**
 * OpenAI models used by the cookie popup post-processing.
 *
 * Classifier calls (popup / page detection and button labelling) are high volume, so they use a cheap model
 * with reasoning disabled. Verification makes two calls per run over long lists of button texts, so it uses
 * a stronger model.
 *
 * Both can be overridden from the environment, e.g. to compare models on the same crawl:
 *   OPENAI_CLASSIFIER_MODEL=gpt-6.1-terra OPENAI_CLASSIFIER_REASONING_EFFORT=low node post-processing/detect-cookie-popups.js ...
 * Set a *_REASONING_EFFORT variable to an empty string to omit the parameter (needed for non-reasoning models).
 */

const CLASSIFIER_MODEL = process.env.OPENAI_CLASSIFIER_MODEL || 'gpt-6-luna';
const CLASSIFIER_REASONING_EFFORT = process.env.OPENAI_CLASSIFIER_REASONING_EFFORT ?? 'none';
const VERIFIER_MODEL = process.env.OPENAI_VERIFIER_MODEL || 'gpt-6.1-terra';
const VERIFIER_REASONING_EFFORT = process.env.OPENAI_VERIFIER_REASONING_EFFORT ?? '';

/**
 * @param {string} model
 * @param {string} reasoningEffort
 * @returns {{model: string, reasoning_effort?: any}}
 */
function modelParams(model, reasoningEffort) {
    // reasoning_effort is passed through as-is: the installed SDK's types predate 'none'.
    return reasoningEffort ? { model, reasoning_effort: reasoningEffort } : { model };
}

/** Parameters for the high-volume popup, page and button classification calls. */
const classifierParams = modelParams(CLASSIFIER_MODEL, CLASSIFIER_REASONING_EFFORT);

/** Parameters for the button text verification calls. */
const verifierParams = modelParams(VERIFIER_MODEL, VERIFIER_REASONING_EFFORT);

module.exports = {
    classifierParams,
    verifierParams,
};
