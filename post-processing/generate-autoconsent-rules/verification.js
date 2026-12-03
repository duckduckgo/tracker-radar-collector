const { zodResponseFormat } = require('openai/helpers/zod');
const { z } = require('zod');
const fs = require('fs');

// reasoning is turned off, as for the classifiers in detection.js
const VERIFICATION_LLM_MODEL = 'gpt-6-luna';
const VERIFICATION_LLM_REASONING_EFFORT = 'none';

/**
 * Run LLM to detect potential false positives and false negatives in button detection.
 * @param {{
 *  openai: import('openai').OpenAI,
 *  rejectButtonTextsFile: string,
 *  otherButtonTextsFile: string,
 * }} params
 * @returns {Promise<{ falsePositive: { potentiallyIncorrectRejectButtons?: string[] }, falseNegative: { potentiallyMissedRejectButtons?: string[] } }>}
 */
async function verifyButtonTexts({ openai, rejectButtonTextsFile, otherButtonTextsFile }) {
    const FalsePositiveSuggestions = z.object({
        potentiallyIncorrectRejectButtons: z.array(z.string()),
    });
    const FalseNegativeSuggestions = z.object({
        potentiallyMissedRejectButtons: z.array(z.string()),
    });
    const results = {
        falsePositive: {},
        falseNegative: {},
    };

    const systemPromptFalsePositive = `
    You are a helpful assistant that reviews the results of button text classification.
    Reject buttons are buttons that let users OPT OUT of optional cookie usage, data sharing, and tracking. Reject buttons MAY accept some essential cookies that are required for the site to function.
    You are given a list of button texts found in cookie popups and classified as a "Reject button".
    Your task is to identify any items that have been classified incorrectly and might be NOT a reject button.
    `;

    const systemPromptFalseNegative = `
    You are a helpful assistant that reviews the results of button text classification.
    Reject buttons are buttons that let users OPT OUT of optional cookie usage, data sharing, and tracking. Reject buttons MAY accept some essential cookies that are required for the site to function.
    You are given a list of button texts found in cookie popups and classified as NOT a "Reject button".
    Your task is to identify any items that have been classified incorrectly and might be a reject button.
    `;

    try {
        const completionFalsePositive = await openai.beta.chat.completions.parse({
            model: VERIFICATION_LLM_MODEL,
            // the installed SDK's types predate 'none', so pass the value through untyped
            reasoning_effort: /** @type {any} */ (VERIFICATION_LLM_REASONING_EFFORT),
            messages: [
                { role: 'system', content: systemPromptFalsePositive },
                {
                    role: 'user',
                    content: await fs.promises.readFile(rejectButtonTextsFile, 'utf8'),
                },
            ],

            response_format: zodResponseFormat(FalsePositiveSuggestions, 'FalsePositiveSuggestions'),
        });
        const resultFalsePositive = completionFalsePositive.choices[0].message.parsed;
        console.log(resultFalsePositive);
        results.falsePositive = resultFalsePositive;
    } catch (error) {
        console.error('Error classifying false positives:', error);
    }

    try {
        const completionFalseNegative = await openai.beta.chat.completions.parse({
            model: VERIFICATION_LLM_MODEL,
            // the installed SDK's types predate 'none', so pass the value through untyped
            reasoning_effort: /** @type {any} */ (VERIFICATION_LLM_REASONING_EFFORT),
            messages: [
                { role: 'system', content: systemPromptFalseNegative },
                {
                    role: 'user',
                    content: await fs.promises.readFile(otherButtonTextsFile, 'utf8'),
                },
            ],

            response_format: zodResponseFormat(FalseNegativeSuggestions, 'FalseNegativeSuggestions'),
        });
        const resultFalseNegative = completionFalseNegative.choices[0].message.parsed;
        console.log(resultFalseNegative);
        results.falseNegative = resultFalseNegative;
    } catch (error) {
        console.error('Error classifying false negatives:', error);
    }
    return results;
}

module.exports = {
    VERIFICATION_LLM_MODEL,
    VERIFICATION_LLM_REASONING_EFFORT,
    verifyButtonTexts,
};
