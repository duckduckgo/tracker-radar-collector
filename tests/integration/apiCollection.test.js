const { crawler, APICallCollector } = require('../../main.js');
const assert = require('assert');
const breakpoints = require('../../collectors/APICalls/breakpoints.js');
const LocalChrome = require('../../browser/LocalChrome');
const { downloadChrome } = require('../../helpers/chromiumDownload');

async function main() {
    // we are testing all APIs that we are monitoring against our privacy test page for fingerprinting

    // Chrome no longer falls back to software WebGL on machines without a GPU (such as CI runners),
    // so opt in to SwiftShader, or the WebGL breakpoints are never hit.
    const browser = new LocalChrome({
        extraArgs: [
            '--enable-unsafe-swiftshader',
            ...(process.env.TRC_UNSAFE_DISABLE_SANDBOX ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
        ],
        headless: true,
        executablePath: await downloadChrome(() => {}),
    });
    await browser.start();

    let apiData;
    try {
        apiData = await crawler(new URL('https://privacy-test-pages.site/privacy-protections/fingerprinting/'), {
            browserConnection: await browser.getConnection(),
            collectors: [new APICallCollector()],

            // There's a bug in APICallCollector: it misses calls made before it's fully initialized. This delay is a workaround for it.
            // see https://app.asana.com/1/137249556945/project/1118485203673454/task/1210055009227658
            // @ts-expect-error we know that #start is a button

            runInEveryFrame: () => setTimeout(() => document.querySelector('#start')?.click(), 500),
        });
    } catch (e) {
        assert(false, `Page load failed - ${e}`);
    } finally {
        await browser.close();
    }

    const apiCalls = apiData.data.apis.callStats['https://privacy-test-pages.site/privacy-protections/fingerprinting/helpers/tests.js'];

    // known fingerprinting breakpoints that are not invoked by our test page
    const knownMissing = [
        'window.name',
        'PerformanceTiming.prototype.navigationStart',
        'Document.cookie getter',
        'Document.cookie setter',
        'CookieStore.prototype.get',
        'CookieStore.prototype.getAll',
        'CookieStore.prototype.set',
        'Navigator.prototype.onLine',
        'Navigator.prototype.keyboard',
        'Navigator.prototype.presentation',
        'Event.prototype.timeStamp',
        'KeyboardEvent.prototype.code',
        'KeyboardEvent.prototype.keyCode',
        'Touch.prototype.force',
        'Touch.prototype.radiusX',
        'Touch.prototype.radiusY',
        'Touch.prototype.rotationAngle',
        'WheelEvent.prototype.deltaX',
        'WheelEvent.prototype.deltaY',
        'WheelEvent.prototype.deltaZ',
        'DeviceOrientationEvent.prototype.alpha',
        'DeviceOrientationEvent.prototype.beta',
        'DeviceOrientationEvent.prototype.gamma',
        'DeviceOrientationEvent.prototype.absolute',
        'DeviceMotionEvent.prototype.acceleration',
        'DeviceMotionEvent.prototype.accelerationIncludingGravity',
        'DeviceMotionEvent.prototype.rotationRate',
        'Animation.prototype.currentTime',
        'Animation.prototype.startTime',
        'Gyroscope.prototype.x',
        'Gyroscope.prototype.y',
        'Gyroscope.prototype.z',
        // method calls
        'Document.prototype.interestCohort',
        'HTMLCanvasElement.prototype.constructor',
        'HTMLCanvasElement.prototype.toBlob',
        'CanvasRenderingContext2D.prototype.isPointInPath',
        'Date.prototype.getTime',
        'WebGLRenderingContext.prototype.getExtension',
        'WebGLRenderingContext.prototype.readPixels',
        'WebGL2RenderingContext.prototype.getContextAttributes',
        'WebGL2RenderingContext.prototype.getExtension',
        'WebGL2RenderingContext.prototype.getParameter',
        'WebGL2RenderingContext.prototype.getShaderPrecisionFormat',
        'WebGL2RenderingContext.prototype.getSupportedExtensions',
        'WebGL2RenderingContext.prototype.readPixels',
        'AudioWorkletNode.prototype.constructor',
        'SharedWorker.prototype.constructor',
        'BroadcastChannel.prototype.constructor',
        'TouchEvent.prototype.constructor',
        'URL.createObjectURL',
        'CSSStyleDeclaration.setProperty("fontFamily",…)',
        'Element.prototype.getClientRects',
        'Sensor.prototype.constructor',
        // bug - we can only test for one matchMedia - all other fail
        'window.matchMedia("prefers-reduced-motion")',
        'window.matchMedia("color-gamut")',
        'window.matchMedia("pointer")',
        // window.openDatabase() is removed in recent Chrome versions
        'window.openDatabase',
        // these seem to have disappeared from the test site
        'WebGLRenderingContext.prototype.getSupportedExtensions',
        'WebGLRenderingContext.prototype.getParameter',
        'WebGLRenderingContext.prototype.getShaderPrecisionFormat',
        'WebGLRenderingContext.prototype.getContextAttributes',
    ];

    breakpoints.forEach((object) => {
        /**
         * @type {string}
         */
        let prefix;

        if (object.proto) {
            prefix = object.proto + '.prototype.';
        } else if (object.global) {
            prefix = object.global + '.';
        }

        object.props.forEach((prop) => {
            const propName = prop.description || prefix + prop.name;

            if (!apiCalls[propName] && !knownMissing.includes(propName)) {
                assert(false, `Missing ${propName} property read.`);
            }
        });
        object.methods.forEach((method) => {
            const methodName = method.description || prefix + method.name;

            if (!apiCalls[methodName] && !knownMissing.includes(methodName)) {
                assert(false, `Missing ${methodName} method call.`);
            }
        });
    });
}

main();
