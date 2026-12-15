const fs = require('fs');
const waitFor = require('../helpers/waitFor');
const ContentScriptCollector = require('./ContentScriptCollector');
const { createTimer } = require('../helpers/timer');
const { wait, TimeoutError } = require('../helpers/wait');
const createDeferred = require('../helpers/deferred');
const { filterCompactRules } = require('@duckduckgo/autoconsent');
const compactRules = require('@duckduckgo/autoconsent/rules/compact-rules.json');

// @ts-ignore
const baseContentScript = fs.readFileSync(
    require.resolve('../node_modules/@duckduckgo/autoconsent/dist/autoconsent.playwright.js'),
    'utf8',
);

const BINDING_NAME_PREFIX = 'cdpAutoconsentSendMessage_';
const SCRAPE_TIMEOUT = 20000;
const OPTOUT_TIMEOUT = 30000;
const DETECT_TIMEOUT = 5000;
const FOUND_TIMEOUT = 5000;

/**
 * @param {string} bindingName
 * @returns {string}
 */
function getAutoconsentContentScript(bindingName) {
    return (
        `
window.autoconsentSendMessage = (msg) => {
    window.${bindingName}(JSON.stringify(msg));
};
` + baseContentScript
    );
}

const cookiePopupScrapeScript = fs.readFileSync(require.resolve('./CookiePopups/scrapeScript.js'), 'utf8');

/**
 * @param {string} url
 * @returns {string}
 */
function normalizeFrameUrl(url) {
    if (!url) {
        return '';
    }
    try {
        const parsed = new URL(url);
        parsed.search = '';
        parsed.hash = '';
        return parsed.href;
    } catch {
        return url.split('?')[0].split('#')[0];
    }
}

class CookiePopupsCollector extends ContentScriptCollector {
    collectorExtraTimeMs = SCRAPE_TIMEOUT + DETECT_TIMEOUT + FOUND_TIMEOUT + OPTOUT_TIMEOUT; // Autoconsent opt-out/opt-in and scraping can take a while

    id() {
        return 'cookiepopups';
    }

    /**
     * @param {CollectorInitOptions} options
     */
    init(options) {
        super.init(options);
        this.shortTimeouts = options.collectorFlags.shortTimeouts;
        this.autoAction = options.collectorFlags.autoconsentAction;
        /** @type {ContentScriptMessage[]} */
        this.receivedMsgs = [];
        /** @type {import('devtools-protocol/types/protocol').Protocol.Runtime.ExecutionContextDescription['uniqueId'] | null} */
        this.selfTestFrame = null;
        /** @type {ScanResult} */
        this.scanResult = {
            snippets: new Set([]),
            patterns: new Set([]),
            filterListMatched: false,
        };

        /** @type {import('../helpers/deferred').Deferred<ScrapeScriptResult[]>} */
        this.scrapeJobDeferred = createDeferred();

        /** @type {Set<string>} */
        this.mainFrameIds = new Set();
        /** @type {Map<string, { frameId: string, isMainFrame: boolean }>} */
        this.contextFrameInfo = new Map();
        /** @type {Map<string, AutoconsentPerformanceResult>} */
        this.performanceResults = new Map();
    }

    /**
     * @param {import('puppeteer-core').CDPSession} session
     * @param {import('devtools-protocol/types/protocol').Protocol.Target.TargetInfo} targetInfo
     */
    addTarget(session, targetInfo) {
        if (targetInfo.type === 'page') {
            this.mainFrameIds.add(targetInfo.targetId);
        }
        super.addTarget(session, targetInfo);
    }

    /**
     * @param {Partial<ContentScriptMessage>} msg
     * @returns {ContentScriptMessage | null}
     */
    findMessage(msg, partial = true) {
        for (const m of this.receivedMsgs) {
            const keysMatch = partial || Object.keys(m).length === Object.keys(msg).length;
            // @ts-ignore
            if (keysMatch && Object.keys(msg).every((k) => m[k] === msg[k])) {
                return m;
            }
        }
        return null;
    }

    /**
     * @param {Partial<ContentScriptMessage>} msg
     * @returns {ContentScriptMessage[]}
     */
    findAllMessages(msg, partial = true) {
        return this.receivedMsgs.filter((m) => {
            const keysMatch = partial || Object.keys(m).length === Object.keys(msg).length;
            // @ts-ignore
            return keysMatch && Object.keys(msg).every((k) => m[k] === msg[k]);
        });
    }

    /**
     * @param {import('puppeteer-core').CDPSession} session
     * @param {import('devtools-protocol/types/protocol').Protocol.Runtime.ExecutionContextDescription} context
     */
    async onIsolatedWorldCreated(session, context) {
        const frameId = context.auxData?.frameId;
        if (frameId) {
            this.contextFrameInfo.set(context.uniqueId, {
                frameId,
                isMainFrame: this.mainFrameIds.has(frameId),
            });
        }

        const bindingName = `${BINDING_NAME_PREFIX}${context.uniqueId.replace(/\W/g, '_')}`;
        session.on('Runtime.bindingCalled', async ({ name, payload }) => {
            if (name === bindingName) {
                try {
                    const msg = JSON.parse(payload);
                    await this.handleMessage(msg, context.uniqueId);
                } catch (e) {
                    if (!this.isIgnoredCdpError(e)) {
                        this.log(`Could not handle autoconsent message ${payload}`, e);
                    }
                }
            }
        });
        try {
            await session.send('Runtime.addBinding', {
                name: bindingName,
                executionContextName: context.name,
            });
        } catch (e) {
            if (!this.isIgnoredCdpError(e)) {
                this.log(`Error adding Autoconsent binding in ${context.uniqueId}: ${e}`);
            }
        }
        try {
            const evalResult = await session.send('Runtime.evaluate', {
                expression: getAutoconsentContentScript(bindingName),
                uniqueContextId: context.uniqueId,
            });
            if (evalResult.exceptionDetails) {
                throw new Error(`Content script injection failed: ${evalResult.exceptionDetails.text}`);
            }
        } catch (e) {
            if (!this.isIgnoredCdpError(e)) {
                this.log(`Error injecting Autoconsent in ${context.uniqueId}: ${e}`);
            }
        }
    }

    /**
     * Implements autoconsent messaging protocol
     *
     * @param {ContentScriptMessage} msg
     * @param {import('devtools-protocol/types/protocol').Protocol.Runtime.ExecutionContextDescription['uniqueId']} executionContextUniqueId
     * @returns {Promise<void>}
     */
    async handleMessage(msg, executionContextUniqueId) {
        this.receivedMsgs.push(msg);
        switch (msg.type) {
            case 'init': {
                /** @type {Partial<AutoconsentConfig>} */
                const autoconsentConfig = {
                    enabled: true,
                    // we need to pass an explicit null here so that autoconsent doesn't use the default value ('optOut').
                    // Note that the opt-in/opt-out may still be triggered later based on this.autoAction.
                    autoAction: null,
                    disabledCmps: [],
                    enablePrehide: false,
                    enableCosmeticRules: true,
                    enableHeuristicDetection: true,
                    enableHeuristicHitTest: true,
                    heuristicMode: 'tier2',
                    detectRetries: 20,
                    isMainWorld: false,
                    performanceLoggingEnabled: true,
                };
                const frameInfo = this.contextFrameInfo.get(executionContextUniqueId);
                const isMainFrame = frameInfo?.isMainFrame ?? true;
                const frameUrl = msg.url || '';
                /** @type {import('../node_modules/@duckduckgo/autoconsent/lib/types').RuleBundle} */
                const filteredRules = {
                    autoconsent: [],
                };
                if (compactRules.index) {
                    filteredRules.compact = filterCompactRules(
                        /** @type {import('../node_modules/@duckduckgo/autoconsent/lib/encoding').IndexedCMPRuleset} */
                        (compactRules),
                        { url: frameUrl, mainFrame: isMainFrame },
                    );
                } else {
                    filteredRules.compact = compactRules;
                }
                await this.cdpSessions.get(executionContextUniqueId)?.send('Runtime.evaluate', {
                    expression: `autoconsentReceiveMessage({ type: "initResp", config: ${JSON.stringify(autoconsentConfig)}, rules: ${JSON.stringify(filteredRules)} })`,
                    uniqueContextId: executionContextUniqueId,
                });
                break;
            }
            case 'popupFound':
                if (this.autoAction) {
                    // wait for the scrape job to finish first
                    await this.scrapeJobDeferred.promise;
                    // trigger the autoconsent action (optOut/optIn)
                    this.log(`Starting ${this.autoAction} for ${msg.cmp} in ${executionContextUniqueId} (${msg.url})`);
                    await this.cdpSessions.get(executionContextUniqueId)?.send('Runtime.evaluate', {
                        expression: `autoconsentReceiveMessage({ type: "${this.autoAction}" })`,
                        uniqueContextId: executionContextUniqueId,
                    });
                }
                break;
            case 'report':
                msg.state.heuristicPatterns.forEach((x) => this.scanResult.patterns.add(x));
                msg.state.heuristicSnippets.forEach((x) => this.scanResult.snippets.add(x));
                if (msg.state.performance) {
                    const frameInfo = this.contextFrameInfo.get(executionContextUniqueId);
                    const url = normalizeFrameUrl(msg.url || '');
                    if (!url) {
                        break;
                    }
                    this.performanceResults.set(url, {
                        url,
                        isMainFrame: frameInfo?.isMainFrame ?? false,
                        ...msg.state.performance,
                    });
                }
                break;
            case 'optInResult':
            case 'optOutResult': {
                this.log(`${msg.type} ${msg.cmp} ${msg.result ? 'succeeded' : 'failed'} in ${executionContextUniqueId} (${msg.url})`);
                if (msg.scheduleSelfTest) {
                    this.selfTestFrame = executionContextUniqueId;
                }
                break;
            }
            case 'autoconsentDone': {
                if (this.selfTestFrame) {
                    await this.cdpSessions.get(this.selfTestFrame)?.send('Runtime.evaluate', {
                        expression: `autoconsentReceiveMessage({ type: "selfTest" })`,
                        allowUnsafeEvalBlockedByCSP: true,
                        uniqueContextId: this.selfTestFrame,
                    });
                }
                break;
            }
            case 'eval': {
                let evalResult = false;
                const session = this.cdpSessions.get(executionContextUniqueId);
                if (!session) {
                    this.log(`Received eval message for executionContextUniqueId ${executionContextUniqueId} but no session found`);
                    break;
                }
                const result = await session.send('Runtime.evaluate', {
                    expression: msg.code,
                    returnByValue: true,
                    allowUnsafeEvalBlockedByCSP: true,
                    uniqueContextId: this.isolated2pageworld.get(executionContextUniqueId), // this must be done in page world
                });
                if (!result.exceptionDetails) {
                    evalResult = Boolean(result.result.value);
                }

                await session.send('Runtime.evaluate', {
                    expression: `autoconsentReceiveMessage({ id: "${msg.id}", type: "evalResp", result: ${JSON.stringify(evalResult)} })`,
                    allowUnsafeEvalBlockedByCSP: true,
                    uniqueContextId: executionContextUniqueId,
                });
                break;
            }
            case 'autoconsentError': {
                this.log(`autoconsent error: ${msg.details}`);
                break;
            }
            default:
        }
    }

    /**
     * @param {{msg: Partial<ContentScriptMessage>, maxTimes?: number, interval?: number}} params
     * @returns {Promise<ContentScriptMessage>}
     */
    async waitForMessage({ msg, maxTimes = 20, interval = 100 }) {
        if (this.shortTimeouts) {
            maxTimes = 1;
        }
        await waitFor(() => Boolean(this.findMessage(msg)), maxTimes, interval);
        return this.findMessage(msg);
    }

    /**
     * @returns {Promise<FoundMessage | null>}
     */
    async waitForPopupFound() {
        // check if anything was detected at all
        const detectedMsg = /** @type {DetectedMessage | null} */ (
            await this.waitForMessage({
                msg: { type: 'cmpDetected' },
                maxTimes: DETECT_TIMEOUT / 200,
                interval: 200,
            })
        );
        if (!detectedMsg) {
            return null;
        }

        // was there a popup?
        const found = /** @type {FoundMessage | null} */ (
            await this.waitForMessage({
                msg: { type: 'popupFound' },
                maxTimes: FOUND_TIMEOUT / 200,
                interval: 200,
            })
        );
        return found;
    }

    /**
     * @param {FoundMessage} popupFoundMsg
     * @returns {Promise<void>}
     */
    async waitForAutoconsentFinish(popupFoundMsg) {
        const resultType = this.autoAction === 'optOut' ? 'optOutResult' : 'optInResult';

        // some cmps take a while to opt-out/opt-in, allow up to 30s here
        const autoActionResult = /** @type {OptOutResultMessage|OptInResultMessage} */ (
            await this.waitForMessage({
                msg: {
                    type: resultType,
                    cmp: popupFoundMsg.cmp,
                },
                maxTimes: OPTOUT_TIMEOUT / 1000,
                interval: 1000,
            })
        );
        if (autoActionResult) {
            if (!autoActionResult.result) {
                return;
            }
        }
        const doneMsg = /** @type {DoneMessage} */ (
            await this.waitForMessage({
                msg: { type: 'autoconsentDone' },
                maxTimes: 10,
                interval: 100,
            })
        );
        if (!doneMsg) {
            return;
        }

        // the final name might be different than the detected name, in case of intermediate rules
        if (this.selfTestFrame) {
            // did self-test succeed?
            await this.waitForMessage({
                msg: { type: 'selfTestResult' },
                maxTimes: 10,
                interval: 100,
            });
        }
    }

    /**
     * @returns {AutoconsentResult[]}
     */
    collectCMPResults() {
        /**
         * @type {AutoconsentResult[]}
         */
        const results = [];

        const doneMsg = /** @type {DoneMessage} */ (
            this.findMessage({
                type: 'autoconsentDone',
            })
        );

        const selfTestResult = /** @type {SelfTestResultMessage} */ (
            this.findMessage({
                type: 'selfTestResult',
            })
        );

        const errorMsgs = /** @type {ErrorMessage[]} */ (
            this.findAllMessages({
                type: 'autoconsentError',
            })
        );
        const errors = errorMsgs.map((e) => JSON.stringify(e.details));

        const detectedRules = /** @type {DetectedMessage[]} */ (this.findAllMessages({ type: 'cmpDetected' }));
        /** @type {string[]} */
        const processedCmps = [];
        for (const msg of detectedRules) {
            if (processedCmps.includes(msg.cmp)) {
                // prevent duplicates
                continue;
            }
            processedCmps.push(msg.cmp);
            /**
             * @type {AutoconsentResult}
             */
            const result = {
                final: Boolean(doneMsg && doneMsg.cmp === msg.cmp),
                name: msg.cmp,
                open: false,
                started: false,
                succeeded: false,
                selfTestFail: Boolean(selfTestResult && !selfTestResult.result),
                errors,
                patterns: Array.from(this.scanResult.patterns),
                snippets: Array.from(this.scanResult.snippets),
                filterListMatched: this.scanResult.filterListMatched,
            };

            const found = this.findMessage({ type: 'popupFound', cmp: msg.cmp });
            if (found) {
                result.open = true;
                if (this.autoAction) {
                    const resultType = this.autoAction === 'optOut' ? 'optOutResult' : 'optInResult';
                    result.started = true;
                    const autoActionResult = /** @type {OptOutResultMessage|OptInResultMessage} */ (
                        this.findMessage({
                            type: resultType,
                            cmp: msg.cmp,
                        })
                    );
                    if (autoActionResult) {
                        result.succeeded = autoActionResult.result;
                    }
                }
            }
            results.push(result);
        }

        return results;
    }

    async collectPerformanceResults() {
        await Promise.all(
            Array.from(this.cdpSessions.entries()).map(async ([executionContextUniqueId, session]) => {
                try {
                    await session.send('Runtime.evaluate', {
                        expression: `autoconsentReceiveMessage({ type: "measurePerformance" })`,
                        uniqueContextId: executionContextUniqueId,
                    });
                } catch (e) {
                    if (!this.isIgnoredCdpError(e)) {
                        this.log(`Error requesting performance data in ${executionContextUniqueId}: ${e}`);
                    }
                }
            }),
        );
    }

    /**
     * @returns {Promise<ScrapeScriptResult[]>}
     */
    scrapePopups() {
        const scrapeScriptTimer = createTimer();
        // launch all scrape tasks in parallel
        /** @type {Promise<ScrapeScriptResult | null>[]} */
        const scrapeTasks = Array.from(this.cdpSessions.entries()).map(async ([executionContextUniqueId, session]) => {
            try {
                const evalResult = await session.send('Runtime.evaluate', {
                    expression: cookiePopupScrapeScript,
                    uniqueContextId: executionContextUniqueId,
                    returnByValue: true,
                    allowUnsafeEvalBlockedByCSP: true,
                });
                if (evalResult.exceptionDetails) {
                    this.log(
                        `Error evaluating scrape script: ${evalResult.exceptionDetails.text} ${evalResult.exceptionDetails.exception?.description}`,
                    );
                    return null;
                }
                /** @type {ScrapeScriptResult} */
                const result = evalResult.result.value;
                if (result.cleanedText || result.potentialPopups.length > 0) {
                    return result;
                }
                return null;
            } catch (e) {
                if (!this.isIgnoredCdpError(e)) {
                    this.log(`Error evaluating scrape script: ${e}`);
                }
                return null;
            }
        });

        // filter out null results
        return Promise.all(scrapeTasks).then((results) => {
            this.log(`Scraping ${scrapeTasks.length} frames took ${scrapeScriptTimer.getElapsedTime()}s`);
            return results.filter(Boolean);
        });
    }

    /**
     * Called after the crawl to retrieve the data. Can be async, can throw errors.
     *
     * @returns {Promise<CookiePopupsCollectorResult>}
     */
    async getData() {
        // start scraping jobs early
        const timeboxedScrapeJob = wait(this.scrapePopups(), SCRAPE_TIMEOUT, 'Scraping popups timed out').then(
            // hook up this promise to the Deferred
            (scrapedFrames) => {
                this.scrapeJobDeferred.resolve(scrapedFrames);
                return scrapedFrames;
            },
            (e) => {
                if (e instanceof TimeoutError) {
                    // do not fail the whole crawl on timeout
                    this.log(e.message);
                    const emptyResult = /** @type {ScrapeScriptResult[]} */ ([]);
                    this.scrapeJobDeferred.resolve(emptyResult);
                    return emptyResult;
                }
                this.scrapeJobDeferred.reject(e);
                throw e;
            },
        );

        const popupFoundTimer = createTimer();
        const popupFound = await this.waitForPopupFound();
        this.log(`Waiting for popupFound took ${popupFoundTimer.getElapsedTime()}s`);
        await this.collectPerformanceResults();
        if (popupFound && this.autoAction) {
            // make sure we start waiting only after the scrape job is done
            await this.scrapeJobDeferred.promise;
            const autoconsentFinishTimer = createTimer();
            await this.waitForAutoconsentFinish(popupFound);
            this.log(`Waiting for autoconsent finish took ${autoconsentFinishTimer.getElapsedTime()}s`);
        }

        const cmps = this.collectCMPResults();

        // if no cmps were found, but there were heuristic matches, add a fake entry
        if (this.scanResult.patterns.size > 0 && cmps.length === 0) {
            cmps.push({
                final: false,
                name: '',
                open: false,
                started: false,
                succeeded: false,
                selfTestFail: false,
                errors: [],
                patterns: Array.from(this.scanResult.patterns),
                snippets: Array.from(this.scanResult.snippets),
                filterListMatched: this.scanResult.filterListMatched,
            });
        }

        const scrapedFrames = await timeboxedScrapeJob;
        return {
            cmps,
            performance: Array.from(this.performanceResults.values()),
            scrapedFrames,
        };
    }
}

/**
 * @typedef CookiePopupsCollectorResult
 * @property {AutoconsentResult[]} cmps
 * @property {AutoconsentPerformanceResult[]} performance
 * @property {ScrapeScriptResult[]} scrapedFrames
 */

/**
 * Durations in ms, one per call. The set of measurements depends on the autoconsent version.
 * @typedef AutoconsentPerformanceResult
 * @property {string} url
 * @property {boolean} isMainFrame
 * @property {number[]} [filterCMPs] only in older autoconsent versions
 * @property {number[]} detectHeuristics
 * @property {number[]} heuristicDetector
 * @property {number[]} findCmpSiteSpecific
 * @property {number[]} findCmpGeneric
 * @property {number[]} findCmpHeuristic
 * @property {number[]} [parseDeclarativeRules]
 */

/**
 * @typedef AutoconsentResult
 * @property {string} name
 * @property {boolean} final
 * @property {boolean} open
 * @property {boolean} started
 * @property {boolean} succeeded
 * @property {boolean} selfTestFail
 * @property {string[]} errors
 * @property {string[]} patterns
 * @property {string[]} snippets
 * @property {boolean} filterListMatched
 */

/**
 * @typedef ScrapeScriptResult
 * @property {boolean} isTop
 * @property {string} origin
 * @property {Viewport} [viewport] absent in older crawls, and in frames that are not inspected
 * @property {string} cleanedText
 * @property {ButtonData[]} buttons
 * @property {PopupData[]} potentialPopups
 * @property {number} [scrapeVersion] see SCRAPE_VERSION in CookiePopups/scrapeScript.js; absent in older crawls
 * @property {boolean} [llmPopupDetected]
 * @property {number | null} [llmPopupProbability] the frame LLM's probability, when it ran (not when a popup in the frame
 *   already matched); null without an answer
 * @property {boolean} [regexPopupDetected]
 * @property {ButtonData[]} [rejectButtons]
 * @property {ButtonData[]} [otherButtons]
 */

/**
 * @typedef Viewport
 * @property {number} width
 * @property {number} height
 * @property {number} scrollX
 * @property {number} scrollY
 */

/**
 * @typedef PopupRect position on the page (viewport position plus scroll), in CSS px; for popups in a frame, on the frame's page
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 */

/**
 * @typedef PopupData
 * @property {string} text
 * @property {string} selector
 * @property {ButtonData[]} buttons
 * @property {'walk'|'hitTest'|'frame'} [source] which autoconsent search found the popup
 * @property {PopupRect} [rect]
 * @property {string} [cssPosition] 'fixed' or 'sticky' when the popup or an ancestor is, otherwise the popup's own position
 * @property {[number, number][]} [hitPoints] viewport points ([x, y] in CSS px) whose hit test reached the popup
 * @property {boolean} [llmMatch]
 * @property {number | null} [llmProbability] the popup LLM's probability, null without an answer
 * @property {boolean} [regexMatch]
 * @property {ButtonData[]} [rejectButtons]
 * @property {ButtonData[]} [otherButtons]
 */

/**
 * @typedef ButtonData
 * @property {string} text
 * @property {string} selector
 * @property {'settings'|'accept'|'reject'|'acknowledge'|'other'} [llmClassification]
 * @property {'settings'|'accept'|'reject'|'acknowledge'|'other'} [regexClassification]
 */

/**
 * @typedef { import('./BaseCollector').CollectorInitOptions } CollectorInitOptions
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/types').AutoAction } AutoAction
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').ContentScriptMessage } ContentScriptMessage
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/types').Config } AutoconsentConfig
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').DetectedMessage } DetectedMessage
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').FoundMessage } FoundMessage
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').SelfTestResultMessage } SelfTestResultMessage
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').ErrorMessage } ErrorMessage
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').OptOutResultMessage } OptOutResultMessage
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').OptInResultMessage } OptInResultMessage
 * @typedef { import('../node_modules/@duckduckgo/autoconsent/lib/messages').DoneMessage } DoneMessage
 * @typedef { { snippets: Set<string>, patterns: Set<string>, filterListMatched: boolean } } ScanResult
 */

module.exports = CookiePopupsCollector;
// exposed for tests that run the injected scripts in a real browser
module.exports.getAutoconsentContentScript = getAutoconsentContentScript;
module.exports.cookiePopupScrapeScript = cookiePopupScrapeScript;
