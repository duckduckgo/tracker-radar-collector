const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    FRAME_LLM_MODEL,
    FRAME_LLM_PROMPT,
    POPUP_LLM_MODEL,
    POPUP_LLM_PROMPT,
    checkHeuristicPatterns,
    classifyButtonTextRegex,
    classifyButtons,
    classifyFrameTextLLM,
    classifyFrameTextRegex,
    classifyPopupTextLLM,
    frameExcerpt,
    popupLLMInput,
    classifyPopupTextRegex,
    cleanButtonText,
    isRejectButton,
    shouldClassifyFrame,
} = require('../../post-processing/generate-autoconsent-rules/detection');
const { verifyButtonTexts } = require('../../post-processing/generate-autoconsent-rules/verification');

// Patterns and their accuracy are tested in autoconsent; these only check the wiring to @duckduckgo/autoconsent/heuristics.
describe('detection', () => {
    it('detects cookie popup text', () => {
        assert.strictEqual(checkHeuristicPatterns('We use cookies to improve your experience'), true);
        assert.strictEqual(checkHeuristicPatterns('Sign up for our newsletter'), false);
    });

    it('classifies button texts', () => {
        assert.strictEqual(classifyButtonTextRegex('Reject all'), 'reject');
        assert.strictEqual(classifyButtonTextRegex('Accept all'), 'accept');
        assert.strictEqual(classifyButtonTextRegex('Cookie settings'), 'settings');
        assert.strictEqual(classifyButtonTextRegex('Got it'), 'acknowledge');
        assert.strictEqual(isRejectButton('Reject all'), true);
        assert.strictEqual(cleanButtonText('  Reject\nALL  '), 'reject all');
    });

    it('splits buttons into reject and other', () => {
        const reject = { text: 'Reject all', selector: '#reject' };
        const accept = { text: 'Accept all', selector: '#accept' };
        assert.deepStrictEqual(classifyButtons([reject, accept]), { rejectButtons: [reject], otherButtons: [accept] });
    });

    it('drops age gates at popup level and next to them at page level', () => {
        const ageGate = 'You must be 18 or older to enter. We use cookies to improve your experience.';
        assert.strictEqual(classifyPopupTextRegex(ageGate), false);
        assert.strictEqual(classifyFrameTextRegex(ageGate), false);
        // a consent notice with its own controls still counts on the page
        const withBanner = `${ageGate}\nAccept all\nReject all`;
        assert.strictEqual(classifyFrameTextRegex(withBanner), true);
    });

    it('skips iframes without buttons', () => {
        assert.strictEqual(shouldClassifyFrame({ cleanedText: 'text', isTop: true, buttons: [] }), true);
        assert.strictEqual(shouldClassifyFrame({ cleanedText: 'text', isTop: false, buttons: [] }), false);
        assert.strictEqual(shouldClassifyFrame({ cleanedText: 'text', isTop: false, buttons: [{}] }), true);
        assert.strictEqual(shouldClassifyFrame({ cleanedText: '', isTop: true, buttons: [{}] }), false);
    });

    describe('LLM classifiers', () => {
        /**
         * @param {boolean | Error} result
         */
        function fakeOpenAI(result) {
            /** @type {any[]} */
            const requests = [];
            const openai = {
                beta: {
                    chat: {
                        completions: {
                            /** @param {any} request */
                            parse: async (request) => {
                                requests.push(request);
                                if (result instanceof Error) {
                                    throw result;
                                }
                                return { choices: [{ message: { parsed: { isCookieConsentNotice: result } } }] };
                            },
                        },
                    },
                },
            };
            return { openai: /** @type {any} */ (openai), requests };
        }

        it('uses the production model and prompt by default', async () => {
            const popup = fakeOpenAI(true);
            assert.strictEqual(await classifyPopupTextLLM(popup.openai, 'popup text'), true);
            assert.strictEqual(await classifyPopupTextLLM(popup.openai, '  popup text \n'), true);
            assert.strictEqual(popup.requests[1].messages[1].content, 'popup text');
            assert.strictEqual(popup.requests[0].model, POPUP_LLM_MODEL);
            assert.strictEqual(POPUP_LLM_MODEL, 'gpt-6-luna');
            assert.strictEqual(popup.requests[0].reasoning_effort, 'none');
            assert.strictEqual(popup.requests[0].messages[0].content, POPUP_LLM_PROMPT);
            assert.strictEqual(popup.requests[0].temperature, 0);

            const frame = fakeOpenAI(false);
            assert.strictEqual(await classifyFrameTextLLM(frame.openai, 'frame text'), false);
            assert.strictEqual(frame.requests[0].model, FRAME_LLM_MODEL);
            assert.strictEqual(FRAME_LLM_MODEL, 'gpt-6-luna');
            assert.strictEqual(frame.requests[0].messages[0].content, FRAME_LLM_PROMPT);
            assert.strictEqual(frame.requests[0].messages[1].content, 'frame text');
            assert.strictEqual(frame.requests[0].temperature, 0);
            assert.strictEqual(frame.requests[0].reasoning_effort, 'none');
        });

        it('sends long frame texts as an excerpt by default', async () => {
            const { openai, requests } = fakeOpenAI(true);
            const text = `${'menu '.repeat(2000)} Wij en onze partners gebruiken cookies. Alles accepteren ${'article '.repeat(2000)}`;
            await classifyFrameTextLLM(openai, text);
            await classifyFrameTextLLM(openai, 'short page');
            await classifyFrameTextLLM(openai, text, { excerpt: 0 });
            const sent = requests[0].messages[1].content;
            assert.ok(sent.length <= 4600, `excerpt length ${sent.length}`);
            assert.ok(sent.includes('Wij en onze partners gebruiken cookies'));
            assert.ok(sent.includes('[...]'));
            assert.strictEqual(requests[1].messages[1].content, 'short page');
            assert.strictEqual(requests[2].messages[1].content, text);
            assert.strictEqual(frameExcerpt('short page'), 'short page');
        });

        it('asks for a category with withCategory and reports the parsed answer', async () => {
            const { openai, requests } = fakeOpenAI(true);
            /** @type {any[]} */
            const results = [];
            assert.strictEqual(await classifyFrameTextLLM(openai, 'text', { withCategory: true, onResult: (r) => results.push(r) }), true);
            assert.strictEqual(requests[0].response_format.json_schema.name, 'CookieConsentNoticeCategory');
            assert.deepStrictEqual(Object.keys(requests[0].response_format.json_schema.schema.properties), [
                'category',
                'isCookieConsentNotice',
            ]);
            assert.ok(requests[0].response_format.json_schema.schema.properties.category.enum.includes('age_gate'));
            assert.deepStrictEqual(results, [{ isCookieConsentNotice: true }]);
            await classifyPopupTextLLM(openai, 'text');
            assert.strictEqual(requests[1].response_format.json_schema.name, 'CookieConsentNoticeClassification');
        });

        it('appends the popup button texts when given', async () => {
            const { openai, requests } = fakeOpenAI(true);
            await classifyPopupTextLLM(openai, ' We use cookies. ', {
                buttons: [{ text: 'Accept\n all' }, { text: 'Accept all' }, { text: ' ' }, { text: 'Reject' }],
                temperature: 0,
            });
            assert.strictEqual(requests[0].messages[1].content, 'We use cookies.\n\nButtons: [Accept all] [Reject]');
            assert.strictEqual(requests[0].temperature, 0);
            assert.strictEqual('buttons' in requests[0], false);
            assert.strictEqual(popupLLMInput('text', []), 'text');
        });

        it('accepts model, prompt and temperature overrides', async () => {
            const { openai, requests } = fakeOpenAI(true);
            await classifyFrameTextLLM(openai, 'text', { model: 'other-model', systemPrompt: 'prompt', temperature: 0.5 });
            assert.strictEqual(requests[0].model, 'other-model');
            assert.strictEqual(requests[0].messages[0].content, 'prompt');
            assert.strictEqual(requests[0].temperature, 0.5);
        });

        it('returns false on API errors unless throwOnError is set', async () => {
            const { openai } = fakeOpenAI(new Error('rate limited'));
            const consoleError = console.error;
            console.error = () => {};
            try {
                assert.strictEqual(await classifyPopupTextLLM(openai, 'text'), false);
            } finally {
                console.error = consoleError;
            }
            await assert.rejects(classifyPopupTextLLM(openai, 'text', { throwOnError: true }), /rate limited/);
        });
    });

    describe('verifyButtonTexts', () => {
        it('sends both button text lists to gpt-6-luna without reasoning', async () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
            const rejectButtonTextsFile = path.join(dir, 'reject.txt');
            const otherButtonTextsFile = path.join(dir, 'other.txt');
            fs.writeFileSync(rejectButtonTextsFile, 'Reject all\nAccept all');
            fs.writeFileSync(otherButtonTextsFile, 'Settings\nDecline');
            /** @type {any[]} */
            const requests = [];
            const openai = /** @type {any} */ ({
                beta: {
                    chat: {
                        completions: {
                            /** @param {any} request */
                            parse: async (request) => {
                                requests.push(request);
                                return {
                                    choices: [
                                        {
                                            message: {
                                                parsed: { potentiallyIncorrectRejectButtons: [], potentiallyMissedRejectButtons: [] },
                                            },
                                        },
                                    ],
                                };
                            },
                        },
                    },
                },
            });
            const consoleLog = console.log;
            console.log = () => {};
            try {
                await verifyButtonTexts({ openai, rejectButtonTextsFile, otherButtonTextsFile });
            } finally {
                console.log = consoleLog;
                fs.rmSync(dir, { recursive: true });
            }
            assert.strictEqual(requests.length, 2);
            assert.deepStrictEqual(
                requests.map((r) => [r.model, r.reasoning_effort, r.messages[1].content]),
                [
                    ['gpt-6-luna', 'none', 'Reject all\nAccept all'],
                    ['gpt-6-luna', 'none', 'Settings\nDecline'],
                ],
            );
        });
    });
});
