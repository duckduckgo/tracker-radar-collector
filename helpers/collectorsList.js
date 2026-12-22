/**
 * @fileoverview Helper that provides IDs of all available collectors (based on the main.js file) and helps creating instances of collectors
 */
const allCollectors = require('../collectors');
const BaseCollector = require('../collectors/BaseCollector');

const collectorClasses = Object.entries(allCollectors)
    .filter(([name]) => name.endsWith('Collector'))
    .map(([, collector]) => collector);
const collectors = collectorClasses.map((CollectorClass) => ({
    // @ts-ignore
    id: new CollectorClass().id(),
    Klass: CollectorClass,
}));

/**
 * @returns {string[]}
 */
function getCollectorIds() {
    return collectors.map(({ id }) => id);
}

/**
 * @param {string|{id:string, settings:any}} idOrObj
 * @returns {BaseCollector}
 */
function createCollector(idOrObj) {
    const id = getCollectorId(idOrObj);
    const c = collectors.find(({ id: i }) => i === id);

    if (!c) {
        throw new Error(`Unknown collector id "${id}".`);
    }

    const settings = getCollectorSettings(idOrObj);

    // @ts-ignore
    return new c.Klass(settings);
}

/**
 * @param {CollectorIdOrObj} idOrObj
 * @returns {string}
 */
function getCollectorId(idOrObj) {
    return typeof idOrObj === 'string' ? idOrObj : idOrObj.id;
}

/**
 * @param {CollectorIdOrObj} idOrObj
 * @returns {Object}
 */
function getCollectorSettings(idOrObj) {
    return typeof idOrObj === 'string' ? {} : idOrObj.settings;
}

/**
 * @param {CollectorDefinition} C
 * @returns {BaseCollector}
 */
function toCollectorInstance(C) {
    if (typeof C === 'function' && C.prototype instanceof BaseCollector) {
        return new C();
    }

    // Deprecated: instances are re-created with no arguments for every crawl,
    // so any settings passed to their constructor are lost.
    // Pass a class, an id or {id, settings} instead.
    if (C instanceof BaseCollector) {
        // @ts-ignore
        return new C.constructor();
    }

    // @ts-ignore can be only collector id or object at this point
    return createCollector(C);
}

module.exports = {
    getCollectorIds,
    createCollector,
    getCollectorId,
    getCollectorSettings,
    toCollectorInstance,
};

/**
 * @typedef CollectorData
 * @property {import('../collectors/APICallCollector').APICallReport=} apis
 * @property {import('../collectors/CookiePopupsCollector').CookiePopupsCollectorResult=} cookiepopups
 * @property {import('../collectors/CookieCollector').CookieData[]=} cookies
 * @property {{ present: string[], visible: string[]}=} elements
 * @property {import('../collectors/RequestCollector').RequestData[]=} requests
 * @property {string=} screenshots
 * @property {import('../collectors/TargetCollector').TargetData[]=} targets
 *
 * @typedef {string|{id:string, settings?:Object}} CollectorIdOrObj
 * @typedef {CollectorIdOrObj|BaseCollector|typeof BaseCollector} CollectorDefinition
 */
