const crawlerConductor = require('./crawlerConductor');
const crawler = require('./crawler');
const collectors = require('./collectors');

// reexport main pieces of code so that they can be easily imported when this project is used as a dependency
// e.g. `const {crawlerConductor} = require('3p-crawler');`
module.exports = {
    crawler,
    crawlerConductor,
    // collectors ↓
    ...collectors,
};
