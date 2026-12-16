const assert = require('assert');
const { toCollectorInstance } = require('../../helpers/collectorsList');
const BaseCollector = require('../../collectors/BaseCollector');

describe('collectorsList', () => {
    describe('toCollectorInstance', () => {
        it('should create collector instance from id string', () => {
            const collector = toCollectorInstance('screenshots');

            assert(collector.id() === 'screenshots');
            assert(collector instanceof BaseCollector);
        });

        it('should create collector instance from object', () => {
            const collector = toCollectorInstance({ id: 'cookies' });

            assert(collector.id() === 'cookies');
            assert(collector instanceof BaseCollector);
        });

        it('should create collectorinstance from class', () => {
            class TestCollector extends BaseCollector {
                id() {
                    return 'test';
                }
            }
            const collector = toCollectorInstance(TestCollector);

            assert(collector.id() === 'test');
            assert(collector instanceof BaseCollector);
        });

        it('should create new collector instance from existing collector instance', () => {
            const source = toCollectorInstance('screenshots');
            const collector = toCollectorInstance(source);

            assert(collector instanceof BaseCollector);
            assert(source !== collector);
        });
    });
});
