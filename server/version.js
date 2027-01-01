'use strict';

const pkg = require('../package.json');

// 版本号以 package.json 为准：发版时改这里 + 打 tag
const VERSION = process.env.APP_VERSION || pkg.version;
const REPO = process.env.GITHUB_REPO || 'hexoblog-web-site/beacon-monitor';

module.exports = { VERSION, REPO, NAME: pkg.name };
