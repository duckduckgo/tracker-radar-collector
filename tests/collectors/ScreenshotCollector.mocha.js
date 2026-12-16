const assert = require('assert');
const sinon = require('sinon');
const ScreenshotCollector = require('../../collectors/ScreenshotCollector');

describe('ScreenshotCollector', () => {
    it('should not capture below the fold by default', async () => {
        const collector = new ScreenshotCollector();
        const mockSession = {
            send: sinon.stub(),
            on: sinon.stub(),
        };

        // @ts-expect-error does not implement all methods
        collector.init({ log: function () {} });

        await collector.addTarget(
            // @ts-expect-error does not implement all methods
            mockSession,
            { type: 'page' },
        );

        await collector.getData();

        const sendCalls = mockSession.send.getCalls();

        assert.ok(sendCalls.length);
        assert.deepEqual(sendCalls[0].args[1], { format: 'jpeg', quality: 50, captureBeyondViewport: false });
    });

    it('should not capture below the fold if fullPage == false', async () => {
        const collector = new ScreenshotCollector({ fullPage: false });
        const mockSession = {
            send: sinon.stub(),
            on: sinon.stub(),
        };

        // @ts-expect-error does not implement all methods
        collector.init({ log: function () {} });

        await collector.addTarget(
            // @ts-expect-error does not implement all methods
            mockSession,
            { type: 'page' },
        );

        await collector.getData();

        const sendCalls = mockSession.send.getCalls();

        assert.ok(sendCalls.length);
        assert.deepEqual(sendCalls[0].args[1], { format: 'jpeg', quality: 50, captureBeyondViewport: false });
    });

    it('should capture below the fold if fullPage == true', async () => {
        const collector = new ScreenshotCollector({ fullPage: true });
        const mockSession = {
            send: sinon.stub(),
            on: sinon.stub(),
        };

        // @ts-expect-error does not implement all methods
        collector.init({ log: function () {} });

        await collector.addTarget(
            // @ts-expect-error does not implement all methods
            mockSession,
            { type: 'page' },
        );

        await collector.getData();

        const sendCalls = mockSession.send.getCalls();

        assert.ok(sendCalls.length);
        assert.deepEqual(sendCalls[0].args[1], { format: 'jpeg', quality: 50, captureBeyondViewport: true });
    });
});
