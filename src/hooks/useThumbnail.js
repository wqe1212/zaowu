import { useEffect, useState } from 'react';

/**
 * 轻量缩略图 Hook（v6 模块三）
 *
 * 画布卡片可选用：
 *   const { src, loading, cached, reason } = useThumbnail(node.data.path);
 *   <img src={src} loading="lazy" decoding="async" />
 *
 * 主进程会异步生成最大边 640px 的 JPEG 并落盘 assets/.thumbs/；
 * 缓存命中时直接复用，nativeImage 不可用时自动回退原图。
 * 本 Hook 不依赖任何业务组件，可渐进接入，不改动现有 DirectorPanel 生命周期。
 */
export default function useThumbnail(filePath, options = {}) {
  const maxEdge = Number(options.maxEdge) || 640;
  const enabled = options.enabled !== false;
  const [state, setState] = useState(() => ({
    src: filePath || '',
    thumbnailPath: '',
    loading: false,
    cached: false,
    reason: '',
  }));

  useEffect(() => {
    if (!filePath || !enabled) {
      setState({ src: filePath || '', thumbnailPath: '', loading: false, cached: false, reason: '' });
      return undefined;
    }
    const api = typeof window !== 'undefined' ? window.zaowuAPI : null;
    if (!api || typeof api.getInfiniteThumbnail !== 'function') {
      setState({
        src: filePath,
        thumbnailPath: '',
        loading: false,
        cached: false,
        reason: '当前运行环境未提供缩略图接口，使用原图',
      });
      return undefined;
    }

    let alive = true;
    setState((prev) => ({ ...prev, src: filePath, loading: true }));
    api.getInfiniteThumbnail({ filePath, maxEdge })
      .then((res) => {
        if (!alive) return;
        setState({
          src: res?.path || filePath,
          thumbnailPath: res?.path && res.path !== filePath ? res.path : '',
          loading: false,
          cached: Boolean(res?.cached),
          reason: String(res?.reason || ''),
        });
      })
      .catch((err) => {
        if (!alive) return;
        setState({
          src: filePath,
          thumbnailPath: '',
          loading: false,
          cached: false,
          reason: err?.message || '缩略图加载失败，使用原图',
        });
      });

    return () => { alive = false; };
  }, [filePath, maxEdge, enabled]);

  return state;
}
