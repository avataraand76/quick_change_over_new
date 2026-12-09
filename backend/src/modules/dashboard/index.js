// backend/src/modules/dashboard/index.js

const routes = require("./dashboard.routes");
const service = require("./dashboard.service");
const repository = require("./dashboard.repository");

module.exports = { routes, service, repository };
