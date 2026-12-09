'use strict';
/**
 * 启动加载窗失败消息中继：主窗口可能在加载窗完成首帧前就 did-fail-load，
 * 这里先缓冲消息，等加载窗就绪后再补发，避免失败提示静默丢失。
 */

function createSplashFailureRelay({ isReady, isAlive, send }) {
  let pending = null;

  function flush() {
    if (pending === null) return false;
    if (!isReady() || !isAlive()) return false;
    const message = pending;
    pending = null;
    send(message);
    return true;
  }

  return {
    markReady() {
      return flush();
    },
    push(message) {
      pending = message || '';
      return flush();
    },
    peek() {
      return pending;
    },
  };
}

module.exports = { createSplashFailureRelay };
