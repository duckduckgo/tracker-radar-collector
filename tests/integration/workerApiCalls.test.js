const http = require('http');
const assert = require('assert');
const { crawler, APICallCollector } = require('../../main.js');

// Every script reports to the server after making its calls, so that a script that didn't run can't pass for one that wasn't recorded.
const EXPECTED_REPORTS = [
    'main.js',
    'unrelated.js',
    'worker.js',
    'lib.js',
    'imported.js',
    'blob worker',
    'importing blob worker',
    'data worker',
];

const NAVIGATOR_PROPS = [
    'appName',
    'appCodeName',
    'appVersion',
    'language',
    'languages',
    'userAgent',
    'platform',
    'hardwareConcurrency',
    'mediaCapabilities',
    'deviceMemory',
    'connection',
    'onLine',
    'permissions',
    'product',
    'storage',
];

const CANVAS_CALLS = `
    const canvas = new OffscreenCanvas(10, 10);
    const ctx = canvas.getContext('2d');
    ctx.measureText('txt');
    ctx.getImageData(0, 0, 1, 1);
    ctx.isPointInPath(5, 5);
    canvas.convertToBlob();
`;

/**
 * @param {string} origin
 * @returns {Object<string, string>}
 */
function getFiles(origin) {
    const report = (/** @type {string} */ name) => `fetch('${origin}/report?${name}');`;
    const blobWorker = (/** @type {string} */ code) => `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(code)}])));`;
    // the code is a part of the worker's URL, so stack traces contain the address from that code
    const dataWorkerCode = `navigator.hardwareConcurrency; ${report('data worker')} const api = "https://example.com/api";`;

    return {
        '/': '<script src="/unrelated.js"></script><script src="/main.js"></script>',
        '/unrelated.js': `document.title = 'test'; ${report('unrelated.js')}`,
        // the delay is needed because calls made while the page is loading can be missed
        '/main.js': `setTimeout(() => {
            navigator.hardwareConcurrency;
            ${CANVAS_CALLS}
            new Worker('/worker.js');
            ${blobWorker(`navigator.hardwareConcurrency; ${report('blob worker')}`)}
            ${blobWorker(`importScripts('${origin}/imported.js'); navigator.hardwareConcurrency; ${report('importing blob worker')}`)}
            new Worker(${JSON.stringify(`data:text/javascript,${dataWorkerCode}`)});
            ${report('main.js')}
        }, 1000);`,
        '/worker.js': `
            importScripts('/lib.js');
            ${NAVIGATOR_PROPS.map((prop) => `navigator.${prop};`).join('\n')}
            navigator.userAgent;
            new Date().getTimezoneOffset();
            indexedDB;
            fonts.check('10px Arial');
            ${CANVAS_CALLS}
            ${report('worker.js')}
        `,
        '/lib.js': `new Date().getTime(); ${report('lib.js')}`,
        '/imported.js': `navigator.language; ${report('imported.js')}`,
    };
}

async function main() {
    /** @type {string[]} */
    const reports = [];
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, `http://${req.headers.host}`);
        if (url.pathname === '/report') {
            reports.push(decodeURIComponent(url.search.slice(1)));
        }
        res.setHeader('Content-Type', url.pathname === '/' ? 'text/html' : 'text/javascript');
        res.end(getFiles(url.origin)[url.pathname]);
    });
    await new Promise((resolve) => {
        server.listen(0, () => resolve(null));
    });
    const origin = `http://localhost:${/** @type {import('net').AddressInfo} */ (server.address()).port}`;

    let apiData;
    try {
        apiData = await crawler(new URL(origin), {
            collectors: [new APICallCollector()],
            collectorFlags: {
                enableAsyncStacktraces: true,
            },
        });
    } catch (e) {
        assert(false, `Page load failed - ${e}`);
    } finally {
        server.close();
    }

    assert.deepStrictEqual(reports.sort(), EXPECTED_REPORTS.sort(), 'Some of the test scripts did not run (once)');

    assert.deepStrictEqual(apiData.data.apis.callStats, {
        [`${origin}/main.js`]: {
            // OffscreenCanvas calls are only tracked in workers
            'Navigator.prototype.hardwareConcurrency': 1,
            'URL.createObjectURL': 2,
        },
        [`${origin}/worker.js`]: {
            ...Object.fromEntries(NAVIGATOR_PROPS.map((prop) => [`Navigator.prototype.${prop}`, 1])),
            'Navigator.prototype.userAgent': 2,
            'Date.prototype.getTimezoneOffset': 1,
            'window.indexedDB': 1,
            'document.fonts.check': 1,
            'CanvasRenderingContext2D.prototype.measureText': 1,
            'CanvasRenderingContext2D.prototype.getImageData': 1,
            'CanvasRenderingContext2D.prototype.isPointInPath': 1,
            'HTMLCanvasElement.prototype.toBlob': 1,
        },
        [`${origin}/lib.js`]: { 'Date.prototype.getTime': 1 },
        // blob: and data: workers are missing because their code doesn't have a URL that we could attribute calls to
        [`${origin}/imported.js`]: {
            'Navigator.prototype.language': 1,
        },
    });
}

main();
