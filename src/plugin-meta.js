"use strict";

// The single place with project-specific identifiers. Everything else imports
// from here instead of hard-coding the id / repo / port.

const PLUGIN_ID = "de.fr.renner.plugin.fusionsolar";
const GITHUB_REPO = "fabiorenner-hub/hmip-hcu-fusionsolar";
const ENV_PREFIX = "HMIP";
const DASHBOARD_PORT = 8088; // unique per plugin (see steering port registry)

module.exports = { PLUGIN_ID, GITHUB_REPO, ENV_PREFIX, DASHBOARD_PORT };
