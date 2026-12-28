// Module adapter used by tests: the demo agent without the HTTP server.
const { respond } = require("./leave-agent.cjs");
module.exports = async ({ message, history, context }) => respond(process.env.LENGJING_TEST_AGENT || "v2", { message, history, context });
