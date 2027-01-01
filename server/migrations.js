'use strict';

/**
 * 统一数据库迁移入口（唯一需要显式调用的初始化函数）
 *
 * 各业务模块（db / engage / friends / traffic）只导出幂等的 migrate() 函数，
 * 在 require 时不再执行建表 / ALTER / 密钥生成 / 历史回填等写库副作用。
 * 顺序按依赖关系固定：
 *   1. 核心库与核心表（settings / monitors / checks / 维护窗口 / 通知渠道）
 *   2. 互动统计表（engage）
 *   3. 友链表（friends，依赖 settings）
 *   4. 流量统计表与初始密钥 / 历史回填（traffic，依赖 settings）
 *   5. 收录提交表（index-push）
 *   6. 种子监控与旧版 webhook 渠道迁移（幂等，只执行一次）
 */

let migrated = false;

function runMigrations() {
  if (migrated) return;
  const db = require('./db');
  db.migrateCore();

  require('./engage').migrate();
  require('./friends').migrate();
  require('./traffic').migrate();
  require('./index-push').migrate();

  // 种子与数据迁移：保持失败不阻断启动
  db.ensureSeed();
  try {
    require('./notify').syncLegacyWebhook();
  } catch (err) {
    console.warn('[notify] 旧版 Webhook 迁移失败:', err.message);
  }

  migrated = true;
}

module.exports = { runMigrations };
