// backend/src/modules/plans/index.js

const routes = require("./plans.routes");
const service = require("./plans.service");
const repository = require("./plans.repository");

module.exports = { routes, service, repository };
