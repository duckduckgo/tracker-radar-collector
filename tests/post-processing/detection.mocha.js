const assert = require('assert');
const {
    BUTTON_LLM_MODEL,
    DECISION_THRESHOLD,
    FRAME_LLM_MODEL,
    FRAME_LLM_PROMPT,
    FRAME_LLM_QUESTION,
    POPUP_LLM_MODEL,
    POPUP_LLM_PROMPT,
    POPUP_LLM_QUESTION,
    checkHeuristicPatterns,
    classifyButtonTextLLM,
    classifyButtonTextRegex,
    classifyButtons,
    classifyFrameTextLLM,
    classifyFrameTextRegex,
    classifyPopup,
    classifyPopupTextLLM,
    frameExcerpt,
    popupLLMInput,
    classifyPopupTextRegex,
    cleanButtonText,
    isRejectButton,
    shouldClassifyFrame,
} = require('../../post-processing/generate-autoconsent-rules/detection');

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
         * A stand-in OpenAI client whose `decisions.create` answers every question: predicates with `probability`,
         * choices with `choice` (or their first option), or a refusal.
         * @param {number | Error | 'refusal'} probability
         * @param {string} [choice]
         */
        function fakeOpenAI(probability, choice) {
            /** @type {any[]} */
            const requests = [];
            const openai = {
                decisions: {
                    /** @param {any} body */
                    create: async (body) => {
                        requests.push(body);
                        if (probability instanceof Error) {
                            throw probability;
                        }
                        const answers = body.questions.map((/** @type {any} */ q) => {
                            if (probability === 'refusal') {
                                return { type: 'refusal', name: q.name };
                            }
                            if (q.type === 'predicate') {
                                return { type: 'predicate', name: q.name, probability };
                            }
                            const value = choice ?? q.choices[0].value;
                            return {
                                type: 'choice',
                                name: q.name,
                                choice: value,
                                confidence: 0.9,
                                probabilities: [{ value, probability: 0.9 }],
                            };
                        });
                        return { model: body.model, answers, usage: { input_tokens: 10, output_tokens: 0 } };
                    },
                },
            };
            return { openai: /** @type {any} */ (openai), requests };
        }

        it('uses the production model, prompt and question by default', async () => {
            const popup = fakeOpenAI(0.9);
            assert.deepStrictEqual(await classifyPopupTextLLM(popup.openai, 'popup text'), {
                isCookieConsentNotice: true,
                probability: 0.9,
            });
            assert.strictEqual((await classifyPopupTextLLM(popup.openai, '  popup text \n')).isCookieConsentNotice, true);
            assert.strictEqual(popup.requests.length, 2);
            const [request] = popup.requests;
            assert.strictEqual(request.model, POPUP_LLM_MODEL);
            assert.strictEqual(POPUP_LLM_MODEL, 'gpt-6-luna');
            assert.deepStrictEqual(request.input[0], {
                role: 'developer',
                content: [{ type: 'input_text', text: POPUP_LLM_PROMPT, prompt_cache_breakpoint: { mode: 'explicit' } }],
            });
            assert.deepStrictEqual(request.input[1], { role: 'user', content: 'popup text' });
            assert.strictEqual(popup.requests[1].input[1].content, 'popup text');
            assert.deepStrictEqual(request.questions, [
                { type: 'predicate', name: 'isCookieConsentNotice', instructions: POPUP_LLM_QUESTION },
            ]);
            assert.strictEqual(request.prompt_cache_key, 'cpm-popup');
            assert.strictEqual('temperature' in request, false);

            const frame = fakeOpenAI(0.1);
            assert.deepStrictEqual(await classifyFrameTextLLM(frame.openai, 'frame text'), {
                isCookieConsentNotice: false,
                probability: 0.1,
            });
            assert.strictEqual(frame.requests[0].model, FRAME_LLM_MODEL);
            assert.strictEqual(FRAME_LLM_MODEL, 'gpt-6-luna');
            assert.strictEqual(frame.requests[0].input[0].content[0].text, FRAME_LLM_PROMPT);
            assert.strictEqual(frame.requests[0].input[1].content, 'frame text');
            assert.strictEqual(frame.requests[0].questions[0].instructions, FRAME_LLM_QUESTION);
            assert.strictEqual(frame.requests[0].prompt_cache_key, 'cpm-frame');
        });

        it('turns the probability into a boolean at the threshold', async () => {
            assert.strictEqual(DECISION_THRESHOLD, 0.5);
            assert.strictEqual((await classifyPopupTextLLM(fakeOpenAI(0.5).openai, 'text')).isCookieConsentNotice, true);
            assert.strictEqual((await classifyPopupTextLLM(fakeOpenAI(0.49).openai, 'text')).isCookieConsentNotice, false);
            assert.strictEqual(
                (await classifyPopupTextLLM(fakeOpenAI(0.3).openai, 'text', { threshold: 0.2 })).isCookieConsentNotice,
                true,
            );
        });

        it('sends long frame texts as an excerpt by default', async () => {
            const { openai, requests } = fakeOpenAI(0.9);
            const text = `${'menu '.repeat(2000)} Wij en onze partners gebruiken cookies. Alles accepteren ${'article '.repeat(2000)}`;
            await classifyFrameTextLLM(openai, text);
            await classifyFrameTextLLM(openai, 'short page');
            await classifyFrameTextLLM(openai, text, { excerpt: 0 });
            const sent = requests[0].input[1].content;
            assert.ok(sent.length <= 4600, `excerpt length ${sent.length}`);
            assert.ok(sent.includes('Wij en onze partners gebruiken cookies'));
            assert.ok(sent.includes('[...]'));
            assert.strictEqual(requests[1].input[1].content, 'short page');
            assert.strictEqual(requests[2].input[1].content, text);
            assert.strictEqual(frameExcerpt('short page'), 'short page');
        });

        it('asks for a category with withCategory and returns the answer', async () => {
            const { openai, requests } = fakeOpenAI(0.8, 'age_gate');
            const result = await classifyFrameTextLLM(openai, 'text', { withCategory: true });
            assert.deepStrictEqual(
                requests[0].questions.map((/** @type {any} */ q) => [q.type, q.name]),
                [
                    ['predicate', 'isCookieConsentNotice'],
                    ['choice', 'category'],
                ],
            );
            assert.ok(requests[0].questions[1].choices.some((/** @type {any} */ c) => c.value === 'age_gate'));
            assert.deepStrictEqual(result, { isCookieConsentNotice: true, probability: 0.8, category: 'age_gate' });
            await classifyPopupTextLLM(openai, 'text');
            assert.strictEqual(requests[1].questions.length, 1);
        });

        it('reports a refusal as false', async () => {
            const { openai } = fakeOpenAI('refusal');
            assert.deepStrictEqual(await classifyPopupTextLLM(openai, 'text', { withCategory: true }), {
                isCookieConsentNotice: false,
                probability: null,
            });
        });

        it('appends the popup button texts when given', async () => {
            const { openai, requests } = fakeOpenAI(0.9);
            await classifyPopupTextLLM(openai, ' We use cookies. ', {
                buttons: [{ text: 'Accept\n all' }, { text: 'Accept all' }, { text: ' ' }, { text: 'Reject' }],
            });
            assert.strictEqual(requests[0].input[1].content, 'We use cookies.\n\nButtons: [Accept all] [Reject]');
            assert.strictEqual('buttons' in requests[0], false);
            assert.strictEqual(popupLLMInput('text', []), 'text');
        });

        it('does not send lone surrogates, which the API rejects', async () => {
            const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
            // the excerpt's head ends at character 810, between the two halves of the emoji
            const text = `${'a'.repeat(809)}😀${'b '.repeat(3000)}`;
            const excerpt = frameExcerpt(text);
            assert.ok(text.length > 4500 && excerpt.length < text.length);
            assert.ok(!lone.test(excerpt), 'excerpt splits a surrogate pair');
            assert.ok(excerpt.startsWith('a'.repeat(809)));

            const { openai, requests } = fakeOpenAI(0.9);
            await classifyFrameTextLLM(openai, 'cut emoji \uD83D', { excerpt: 0 });
            await classifyPopupTextLLM(openai, '\uDE00 We use cookies 😀');
            assert.strictEqual(requests[0].input[1].content, 'cut emoji �');
            assert.strictEqual(requests[1].input[1].content, '� We use cookies 😀');
        });

        it('accepts model, prompt and question overrides', async () => {
            const { openai, requests } = fakeOpenAI(0.9);
            await classifyFrameTextLLM(openai, 'text', { model: 'other-model', systemPrompt: 'prompt', question: 'question?' });
            assert.strictEqual(requests[0].model, 'other-model');
            assert.strictEqual(requests[0].input[0].content[0].text, 'prompt');
            assert.strictEqual(requests[0].questions[0].instructions, 'question?');
        });

        it('returns a negative result on API errors unless throwOnError is set', async () => {
            const { openai } = fakeOpenAI(new Error('rate limited'));
            const consoleError = console.error;
            console.error = () => {};
            try {
                assert.deepStrictEqual(await classifyPopupTextLLM(openai, 'text'), { isCookieConsentNotice: false, probability: null });
            } finally {
                console.error = consoleError;
            }
            await assert.rejects(classifyPopupTextLLM(openai, 'text', { throwOnError: true }), /rate limited/);
        });

        it('stores the popup probability next to the match', async () => {
            const { openai } = fakeOpenAI(0.2);
            const result = await classifyPopup({ text: 'We use cookies.', selector: '#popup', buttons: [] }, openai);
            assert.strictEqual(result.llmMatch, false);
            assert.strictEqual(result.llmProbability, 0.2);
            const empty = await classifyPopup({ text: ' ', selector: '#popup', buttons: [] }, openai);
            assert.strictEqual(empty.llmProbability, null);
        });

        it('classifies button texts with a choice question and caches them', async () => {
            const { openai, requests } = fakeOpenAI(0.9, 'reject');
            assert.strictEqual(await classifyButtonTextLLM(openai, 'Nur notwendige'), 'reject');
            assert.strictEqual(await classifyButtonTextLLM(openai, '  nur NOTWENDIGE '), 'reject');
            assert.strictEqual(requests.length, 1);
            assert.strictEqual(requests[0].model, BUTTON_LLM_MODEL);
            assert.deepStrictEqual(requests[0].input[1], { role: 'user', content: '"nur notwendige"' });
            assert.deepStrictEqual(
                requests[0].questions[0].choices.map((/** @type {any} */ c) => c.value),
                ['settings', 'accept', 'reject', 'acknowledge', 'other'],
            );
            const refused = fakeOpenAI('refusal');
            assert.strictEqual(await classifyButtonTextLLM(refused.openai, 'Something else'), 'other');
        });
    });
});
