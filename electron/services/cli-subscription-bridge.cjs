'use strict';
/**
 * 统一桥接导出入口：兼容旧引用（cli-bridge + web-member-bridge 空存根），
 * 同时导出 ACP 与能力探测相关服务引用。
 */
const cliBridge = require('./cli-bridge.cjs');
const webMemberBridge = require('./web-member-bridge.cjs');
const acpRegistry = require('./acp-registry.cjs');
const acpClient = require('./acp-client.cjs');

module.exports = {
  ...cliBridge,
  ...webMemberBridge,
  acpRegistry,
  acpClient,
};
