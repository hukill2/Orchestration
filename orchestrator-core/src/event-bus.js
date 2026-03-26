const { EventEmitter } = require('events');

class OrchestratorEventBus extends EventEmitter {}

module.exports = new OrchestratorEventBus();
