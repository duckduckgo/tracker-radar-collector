const APICallCollector = require('../../collectors/APICallCollector');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

/** @type {import('devtools-protocol/types/protocol').Protocol.Debugger.PausedEvent} */
const pausedEventExample = JSON.parse(fs.readFileSync(path.join(__dirname, './fixtures/debugger-paused.json'), 'utf8'));

describe('APICallCollector', () => {
    /**
     * @type {APICallCollector}
     */
    let collector;
    /**
     * @type {Array<{name: String, callback: function}>}
     */
    let listeners;

    /**
     * @type {Array<String>}
     */
    let commands;

    /**
     * @type {Array<String>}
     */
    let expressions;

    /**
     * @type {Array<String>}
     */
    let conditions;

    /**
     * @type {number}
     */
    let breakpointIdCnt;

    const fakeCDPClient = {
        send: (/** @type {String} **/ command, /** @type {any} **/ params) => {
            commands.push(command);
            if (command === 'Runtime.evaluate') {
                expressions.push(params.expression);
                return Promise.resolve({
                    result: {
                        objectId: 1,
                    },
                });
            } else if (command === 'Debugger.setBreakpointOnFunctionCall') {
                conditions.push(params.condition);
                if (params.condition.includes('Navigator.prototype.plugins')) {
                    return Promise.resolve({
                        breakpointId: '7:76',
                    });
                }
                return Promise.resolve({
                    breakpointId: `${breakpointIdCnt++}`,
                });
            }
            return Promise.resolve();
        },
        on: (/** @type {string} **/ name, /** @type {function(object)} **/ callback) => {
            listeners.push({ name, callback });
            return Promise.resolve();
        },
    };

    beforeEach(async () => {
        listeners = [];
        commands = [];
        expressions = [];
        conditions = [];
        breakpointIdCnt = 1;
        collector = new APICallCollector();
        // @ts-ignore no need to provide all params
        collector.init({
            log: () => {},
        });

        // @ts-ignore not a real CDP client
        await collector.addTarget(fakeCDPClient, { type: 'page', url: 'https://example.com' });

        const executionContextCreated = listeners.find((a) => a.name === 'Runtime.executionContextCreated');
        assert(executionContextCreated, 'executionContextCreated listener was set');

        await executionContextCreated.callback({
            context: {
                id: 1,
                origin: 'https://example.com/',
                auxData: {},
            },
        });
    });

    it('should handle runtime call records', () => {
        assert(commands.filter((c) => c === 'Debugger.setBreakpointOnFunctionCall').length > 30, 'Breakpoints set');

        const bindingCalled = listeners.find((a) => a.name === 'Runtime.bindingCalled');
        assert(bindingCalled, 'bindingCalled listener was set');

        bindingCalled.callback({
            name: 'registerAPICall',
            payload: JSON.stringify({
                description: 'window.devicePixelRatio',
                stack: '<anonymous>:1:10\n(https://example.com/bad.js:1:23)',
                args: [],
                url: 'https://example.com/bad.js',
            }),
        });

        // same call again
        bindingCalled.callback({
            name: 'registerAPICall',
            payload: JSON.stringify({
                description: 'window.devicePixelRatio',
                stack: '<anonymous>:1:10\n(https://example.com/bad.js:1:23)',
                args: [],
                url: 'https://example.com/bad.js',
            }),
        });

        // different api, different script
        bindingCalled.callback({
            name: 'registerAPICall',
            payload: JSON.stringify({
                description: 'Navigator.prototype.userAgent',
                stack: '(https://example.com/different.js:1:23)\n(https://example.com/different.js:2:23)',
                args: [],
                url: 'https://example.com/different.js',
            }),
        });

        // API call that gets saved with arguments
        bindingCalled.callback({
            name: 'registerAPICall',
            payload: JSON.stringify({
                description: 'Document.cookie setter',
                stack: '(https://example.com/different.js:1:23)\n(https://example.com/different.js:2:23)',
                args: ['uuid=123'],
                url: 'https://example.com/different.js',
            }),
        });

        // Some real-life stack example
        bindingCalled.callback({
            name: 'registerAPICall',
            payload: JSON.stringify({
                description: 'Navigator.prototype.userAgent',
                stack:
                    'Error\n' +
                    '    at eval (eval at <anonymous> (:25:46), <anonymous>:4:29)\n' +
                    '    at <anonymous>:25:46\n' +
                    '    at <anonymous>:37:3\n' +
                    '    at https://static.zdassets.com/ekr/snippet.js?key=0f2412b9-0d39-4b87-a4af-f7edd25c9d3a:1:8383\n' +
                    '    at https://static.zdassets.com/ekr/snippet.js?key=0f2412b9-0d39-4b87-a4af-f7edd25c9d3a:1:3779',
                args: [],
                url: 'https://static.zdassets.com/ekr/snippet.js',
            }),
        });

        const data = collector.getData({ finalUrl: 'https://example.com/' });

        assert.deepStrictEqual(data, {
            callStats: {
                'https://example.com/bad.js': { 'window.devicePixelRatio': 2 },
                'https://example.com/different.js': { 'Navigator.prototype.userAgent': 1, 'Document.cookie setter': 1 },
                'https://static.zdassets.com/ekr/snippet.js': { 'Navigator.prototype.userAgent': 1 },
            },
            savedCalls: [
                {
                    source: 'https://example.com/different.js',
                    description: 'Document.cookie setter',
                    arguments: ['uuid=123'],
                },
            ],
        });
    });

    it('should handle async stack traces', () => {
        const debuggerPaused = listeners.find((a) => a.name === 'Debugger.paused');
        assert(debuggerPaused, 'Debugger.paused listener was set');

        const scriptParsed = listeners.find((a) => a.name === 'Debugger.scriptParsed');
        assert(scriptParsed, 'Debugger.scriptParsed listener was set');

        // Async stack example
        debuggerPaused.callback(pausedEventExample);

        const data = collector.getData({ finalUrl: 'https://example.com/' });

        assert.deepStrictEqual(data, {
            callStats: {
                'https://example.com/_nuxt/5f888f5.js': { 'Navigator.prototype.plugins': 1 },
            },
            savedCalls: [],
        });
    });

    it('should not set worker breakpoints on pages', () => {
        assert(expressions.length > 100, 'Page breakpoints set');
        const workerApis = /WorkerNavigator|WorkerGlobalScope|OffscreenCanvas|getPrototypeOf\(fonts\)/;
        assert.deepStrictEqual(
            expressions.filter((e) => workerApis.test(e)),
            [],
        );
    });

    it('should report calls through `window` on pages', () => {
        assert(conditions.length > 100, 'Page breakpoints set');
        // `window.` keeps this independent of the variables of the page
        assert(conditions.every((c) => c.includes('window.registerAPICall(')));
    });

    it('should attribute blob: scripts on pages to the URL from the stack', () => {
        recordCall('at blob:https://example.com/1234-1234:2:11', 'https://example.com/1234-1234');

        assert.deepStrictEqual(collector.getData({ finalUrl: 'https://example.com/' }).callStats, {
            'https://example.com/1234-1234': { 'Navigator.prototype.userAgent': 1 },
        });
    });

    /**
     * @param {string} frame top frame of the stack
     * @param {string} url
     */
    function recordCall(frame, url) {
        const bindingCalled = listeners.find((a) => a.name === 'Runtime.bindingCalled');
        bindingCalled.callback({
            name: 'registerAPICall',
            payload: JSON.stringify({ description: 'Navigator.prototype.userAgent', stack: `Error\n    ${frame}`, url }),
        });
    }

    describe('in workers', () => {
        beforeEach(async () => {
            listeners = [];
            commands = [];
            expressions = [];
            // @ts-ignore no need to provide all params
            collector.init({ log: () => {}, collectorFlags: { enableAsyncStacktraces: true } });
            // @ts-ignore not a real CDP client
            await collector.addTarget(fakeCDPClient, { type: 'worker', url: 'https://example.com/worker.js' });
        });

        it('should set everything up with a single command', () => {
            assert.deepStrictEqual(commands, [
                'Runtime.addBinding',
                'Debugger.enable',
                'Runtime.enable',
                'Runtime.setAsyncCallStackDepth',
                'Runtime.evaluate',
            ]);
        });

        /**
         * @returns {Object<string, string>} breakpoint conditions by function name
         */
        function getWorkerConditions() {
            /** @type {Object<string, string>} */
            const workerConditions = {};
            // new contexts have the JS built-ins, but none of the web APIs
            vm.runInNewContext(expressions[0], {
                debug: (/** @type {function} */ fn, /** @type {string} */ condition) => {
                    workerConditions[fn.name] = condition;
                },
                WorkerNavigator: class {
                    get platform() {
                        return '';
                    }
                },
            });
            return workerConditions;
        }

        it('should set all available breakpoints and never pause', () => {
            const workerConditions = getWorkerConditions();
            const names = ['get platform', 'getTime', 'getTimezoneOffset', 'resolvedOptions'];
            assert.deepStrictEqual(Object.keys(workerConditions).sort(), names);
            for (const condition of Object.values(workerConditions)) {
                assert.strictEqual(vm.runInNewContext(condition), false, 'Does not pause when there is no URL in the stack');
            }
        });

        it('should report calls without using `window`', () => {
            assert(!expressions[0].includes('window.registerAPICall'));

            const condition = getWorkerConditions()['get platform'];
            assert(!condition.includes('window.'));

            /** @type {string[]} */
            const payloads = [];
            const context = { registerAPICall: (/** @type {string} */ payload) => payloads.push(payload) };
            vm.runInNewContext(condition, context, { filename: 'https://example.com/worker.js' });

            const [{ description, url }] = payloads.map((p) => JSON.parse(p));
            assert.strictEqual(description, 'Navigator.prototype.platform', 'Reported under the name of the original API');
            assert.strictEqual(url, 'https://example.com/worker.js');
        });

        it('should attribute calls to worker files and imported scripts', () => {
            const urls = [
                'https://example.com/worker.js',
                'https://cdn.example/lib.js?from=blob:https://example.com/1234-1234',
                'https://cdn.example/lib.js?icon=(data:,https://example.com/',
            ];
            recordCall(`at ${urls[0]}:1:11`, urls[0]);
            recordCall(`at eval (eval at init (${urls[1]}:1:38), <anonymous>:1:11)`, urls[1]);
            recordCall(`at init (${urls[2]}:1:11)`, urls[2]);

            const { callStats } = collector.getData({ finalUrl: 'https://example.com/' });
            assert.deepStrictEqual(Object.keys(callStats), urls);
        });

        it('should attribute calls to an imported script when it is called by a blob: script', () => {
            recordCall(
                'at init (https://cdn.example/lib.js:1:11)\n    at blob:https://example.com/1234-1234:1:1',
                'https://cdn.example/lib.js',
            );

            assert.deepStrictEqual(collector.getData({ finalUrl: 'https://example.com/' }).callStats, {
                'https://cdn.example/lib.js': { 'Navigator.prototype.userAgent': 1 },
            });
        });

        it('should ignore calls made by blob: and data: scripts', () => {
            recordCall('at blob:https://example.com/1234-1234:2:11', 'https://example.com/1234-1234');
            recordCall('at eval (eval at f (blob:https://example.com/1234-1234:1:24), <anonymous>:5:16)', 'https://example.com/1234-1234');
            recordCall('at data:text/javascript,const a="https://example.com/api";f():1:35', 'https://example.com/api";f()');
            recordCall('at f (data:text/javascript,const a="https://example.com/api":1:24)', 'https://example.com/api"');

            assert.deepStrictEqual(collector.getData({ finalUrl: 'https://example.com/' }).callStats, {});
        });

        it('should not attribute calls made by blob: and data: scripts to an imported script that called them', () => {
            recordCall(
                'at f (data:text/javascript;base64,ZigpOw==:1:16)\n    at https://cdn.example/lib.js:1:1',
                'https://cdn.example/lib.js',
            );
            recordCall('at f (blob:null/1234-1234:1:16)\n    at https://cdn.example/lib.js:1:1', 'https://cdn.example/lib.js');

            assert.deepStrictEqual(collector.getData({ finalUrl: 'https://example.com/' }).callStats, {});
        });

        it('should report a failed setup', async () => {
            const send = (/** @type {String} **/ command) =>
                Promise.resolve(command === 'Runtime.evaluate' ? { exceptionDetails: { text: 'Uncaught ReferenceError' } } : {});

            await assert.rejects(
                // @ts-ignore not a real CDP client
                collector.addTarget({ ...fakeCDPClient, send }, { type: 'worker', url: 'https://example.com/worker.js' }),
                /Uncaught ReferenceError/,
            );
        });
    });

    it('should not track shared and service workers', async () => {
        commands = [];

        for (const type of ['shared_worker', 'service_worker']) {
            // @ts-ignore not a real CDP client
            await collector.addTarget(fakeCDPClient, { type, url: 'https://example.com/worker.js' });
        }

        assert(!commands.includes('Runtime.evaluate'), 'No breakpoints set');
    });
});
