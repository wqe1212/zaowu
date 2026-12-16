import React, { useState, useEffect } from 'react';
import { ZwIcon } from './Icons.jsx';
import SopVersionHistoryPanel from './SopVersionHistoryPanel.jsx';
import { usePresence } from '../hooks/usePresence.js';
import { partitionTemplateItems } from '../../shared/template-catalog.cjs';

export default function SopMarketplaceModal({
  open,
  initialTab = 'local',
  workflowItems = [],
  activeSop,
  activePath,
  onSelectWorkflow,
  onCreateBlank,
  onImportLocalFile,
  onImportFromUrl,
  onShareCurrent,
  onInstalledSop,
  onClose,
  language = 'zh-CN',
}) {
  const [tab, setTab] = useState(initialTab); // 'local' | 'new' | 'market'
  const [blankName, setBlankName] = useState('');
  const [blankCategory, setBlankCategory] = useState('自定义');
  const [nameError, setNameError] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [urlError, setUrlError] = useState('');
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketItems, setMarketItems] = useState([]);
  const [marketSource, setMarketSource] = useState('');
  const [likedIds, setLikedIds] = useState(() => {
    try { return JSON.parse(localStorage.getItem('zaowu_liked_sops') || '[]'); } catch { return []; }
  });
  const [shareConfirmOpen, setShareConfirmOpen] = useState(false);
  const [versionItem, setVersionItem] = useState(null);
  const [showMoreTemplates, setShowMoreTemplates] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const { mounted, state } = usePresence(open, 170);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[role="alertdialog"]')) return;
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      setTab(initialTab || 'local');
      setStatusMsg('');
      setUrlError('');
      setNameError(false);
    } else {
      setVersionItem(null);
      setStatusMsg('');
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (open && tab === 'market' && marketItems.length === 0) {
      loadMarket();
    }
  }, [open, tab]);

  const loadMarket = async () => {
    if (!window.zaowuAPI?.listMarketplaceSops) return;
    setMarketLoading(true);
    try {
      const res = await window.zaowuAPI.listMarketplaceSops();
      setMarketItems(res?.items || []);
      setMarketSource(res?.sourceType || 'offline_curated');
    } catch (err) {
      setStatusMsg(`拉取市场失败：${err.message}`);
    } finally {
      setMarketLoading(false);
    }
  };

  if (!mounted) return null;

  const toggleLike = (item) => {
    const exists = likedIds.includes(item.id);
    const next = exists ? likedIds.filter((x) => x !== item.id) : [...likedIds, item.id];
    setLikedIds(next);
    try { localStorage.setItem('zaowu_liked_sops', JSON.stringify(next)); } catch {}
    if (!exists && item.issueUrl && window.zaowuAPI?.openExternal) {
      window.zaowuAPI.openExternal(item.issueUrl);
    }
  };

  const handleCreate = async () => {
    const clean = blankName.trim();
    if (!clean) {
      setNameError(true);
      setStatusMsg('先填写新工作流名称');
      return;
    }
    setNameError(false);
    await onCreateBlank?.({ name: clean, category: blankCategory.trim() || '自定义' });
    onClose?.();
  };

  const handleUrlImport = async () => {
    const clean = importUrl.trim();
    if (!clean || !/\.sop\.json(\?.*)?$/i.test(clean)) {
      setUrlError('请贴入以 .sop.json 结尾的公开直链');
      return;
    }
    setUrlError('');
    await onImportFromUrl?.(clean);
    onClose?.();
  };

  return (
    <div className="zw-ov is-submodal" data-state={state} role="dialog" aria-modal="true" aria-label="SOP 门户与社区插件市场" onClick={onClose}>
      <div className="zw-big" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <ZwIcon name="layout-grid" size={18} />
          <b>SOP 门户与社区插件市场</b>
          <span>新建工作流 · 导入 · 零成本社区 SOP 插件市场</span>
          <span className="sp" />
          <button type="button" className="zw-ib" onClick={onClose} title="关闭">
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-tabs" style={{ padding: '0 22px' }}>
          <button type="button" className={tab === 'local' ? 'on' : ''} onClick={() => setTab('local')}>
            我的工作流 ({workflowItems.length})
          </button>
          <button type="button" className={tab === 'new' ? 'on' : ''} onClick={() => setTab('new')}>
            新建或导入 SOP
          </button>
          <button type="button" className={tab === 'market' ? 'on' : ''} onClick={() => setTab('market')}>
            社区 SOP 插件市场（GitHub 免费驱动）
          </button>
        </div>

        <div className="zw-big-b">
          {versionItem ? (
            <SopVersionHistoryPanel
              filePath={versionItem.filePath}
              sopName={versionItem.sop?.meta?.name || versionItem.fileName}
              onBack={() => setVersionItem(null)}
              onStatus={(msg) => setStatusMsg(msg)}
              onRestored={async () => { await onInstalledSop?.({ filePath: versionItem.filePath }); }}
              language={language}
            />
          ) : (
            <>
          {tab === 'local' && (() => {
            const partition = partitionTemplateItems(workflowItems);
            const renderRow = (item, featured = false) => {
              const isCur = item.filePath === activePath;
              const title = item.ok ? item.sop.meta.name : item.fileName;
              return (
                <div
                  key={item.filePath}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '12px 0',
                    borderBottom: '1px solid var(--line)',
                  }}
                  data-testid={featured ? 'market-featured-template' : undefined}
                >
                  <span
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      display: 'grid',
                      placeItems: 'center',
                      background: 'var(--surface-2)',
                      color: 'var(--text-2)',
                      flex: 'none',
                    }}
                  >
                    <ZwIcon name="workflow" size={16} />
                  </span>
                  <div className="u-f1 u-minw0">
                    <b style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-14)', fontWeight: 500, flexWrap: 'wrap' }}>
                      <span>{title}</span>
                      {featured && <span className="zw-badge acc">推荐：团队标准生产线（免配置体验）</span>}
                      {isCur && <span className="zw-badge acc">当前</span>}
                      {!item.ok && <span className="zw-badge warn">异常 · 待修复</span>}
                    </b>
                    <span className="u-fs12 u-c3">
                      {item.ok
                        ? (featured
                          ? '品牌 / 电商 30 秒宣发合规成片线：并行画面与配音分支 + 人工审校签字闸门，免 API Key 可先体验离线沙盒'
                          : `流程 · ${item.sop.nodes?.length || 0} 个节点 · ${item.sop.meta?.category || '通用'}`)
                        : (item.errors?.[0] || '文件校验未通过，载入后可自动补齐或修复')}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                    <button
                      type="button"
                      className="zw-btn sm ghost"
                      onClick={() => setVersionItem(item)}
                      title="查看明文 SOP 版本历史、diff、回滚与交付包"
                    >
                      <ZwIcon name="history" size={13} />
                      <span>版本</span>
                    </button>
                    <button
                      type="button"
                      className={`zw-btn sm${isCur ? ' ghost' : ' pri'}`}
                      onClick={() => {
                        onSelectWorkflow?.(item);
                        onClose?.();
                      }}
                    >
                      {!item.ok && <ZwIcon name="triangle-alert" size={13} />}
                      <span>{item.ok ? '载入此流程' : '载入并修复'}</span>
                    </button>
                  </div>
                </div>
              );
            };
            return (
              <div className="u-grid">
                {partition.featured && (
                  <div className="u-bd u-r12 u-p12" style={{ borderColor: 'var(--accent)' }}>
                    {renderRow(partition.featured, true)}
                  </div>
                )}
                {partition.others.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="zw-btn sm ghost"
                      onClick={() => setShowMoreTemplates((v) => !v)}
                      style={{ justifySelf: 'start' }}
                      data-testid="market-more-templates-btn"
                    >
                      <ZwIcon name={showMoreTemplates ? 'chevron-down' : 'chevron-right'} size={13} />
                      更多行业模板（{partition.others.length} 套）
                    </button>
                    {(showMoreTemplates || !partition.featured) && partition.others.map((item) => renderRow(item, false))}
                  </>
                )}
                {partition.total === 0 && <div className="u-fs12 u-c3">暂无本地工作流</div>}
              </div>
            );
          })()}

          {tab === 'new' && (
            <div className="u-grid u-g14">
              <div className="u-bd u-r14 u-p16">
                <b className="u-fs14 u-block u-mb10">从零新建自定义空白 SOP</b>
                <div className="u-grid u-cols2 u-g12">
                  <div>
                    <label className="u-block u-fs12 u-c3 u-mb4">
                      新工作流名称
                    </label>
                    <input
                      type="text"
                      className={`zw-inp${nameError ? ' bad' : ''}`}
                      value={blankName}
                      onChange={(e) => {
                        setBlankName(e.target.value);
                        if (e.target.value.trim()) setNameError(false);
                      }}
                      placeholder="如：抖音新品投流闭环 / 情绪短片二创流"
                    />
                  </div>
                  <div>
                    <label className="u-block u-fs12 u-c3 u-mb4">
                      所属分类标签
                    </label>
                    <input
                      type="text"
                      className="zw-inp"
                      value={blankCategory}
                      onChange={(e) => setBlankCategory(e.target.value)}
                      placeholder="自定义 / 电商 / 社区 / 短剧"
                    />
                  </div>
                </div>
                <button type="button" className="zw-btn sm pri u-mt12" onClick={handleCreate}>
                  <ZwIcon name="plus" size={13} />
                  <span>立即新建并铺入专家画布</span>
                </button>
              </div>

              <div className="u-bd u-r14 u-p16 u-grid u-g10">
                <b className="u-fs14">导入外部 SOP（本地文件或在线链接）</b>
                <div>
                  <button
                    type="button"
                    className="zw-btn sm"
                    onClick={async () => {
                      await onImportLocalFile?.();
                      onClose?.();
                    }}
                  >
                    <ZwIcon name="file-up" size={13} />
                    <span>从本地电脑选择 .sop.json 文件导入</span>
                  </button>
                </div>
                <div className="u-flex u-g8">
                  <input
                    type="text"
                    className="zw-inp zw-mono"
                    value={importUrl}
                    onChange={(e) => {
                      setImportUrl(e.target.value);
                      setUrlError('');
                    }}
                    placeholder="或贴入公开 .sop.json 直链 URL（如 GitHub Raw）"
                  />
                  <button type="button" className="zw-btn sm pri" onClick={handleUrlImport}>
                    拉取导入
                  </button>
                </div>
                {urlError && <div className="u-fs12 u-cerr">{urlError}</div>}
              </div>

              {activeSop && (
                <div className="u-bd u-r14 u-p16">
                  <b className="u-fs14 u-block u-mb4">一键分享当前 SOP 到 GitHub 社区市场</b>
                  <p style={{ margin: '0 0 10px', fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>
                    基于 GitHub 开源仓库免服务器直读。会生成一个可公开下载的 .sop.json 与投稿说明，提交前由你确认。
                  </p>
                  <div className="u-flex u-g8 u-ac">
                    <button type="button" className="zw-btn sm" onClick={() => setShareConfirmOpen(true)}>
                      <ZwIcon name="share-2" size={13} />
                      <span>投稿当前 SOP（{activeSop.meta?.name}）</span>
                    </button>
                    {shareConfirmOpen && (
                      <div className="u-flex u-ac u-g8">
                        <span className="u-fs12 u-cwarn">
                          确认在浏览器打开 GitHub PR 投稿页？
                        </span>
                        <button
                          type="button"
                          className="zw-btn sm pri"
                          onClick={() => {
                            setShareConfirmOpen(false);
                            onShareCurrent?.(activeSop);
                          }}
                        >
                          确认打开
                        </button>
                        <button type="button" className="zw-btn sm ghost" onClick={() => setShareConfirmOpen(false)}>
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'market' && (
            <div className="u-grid u-g14">
              <div className="u-flex u-ac u-g10">
                <span className="u-fs12 u-c3">
                  {marketLoading
                    ? '正在从 GitHub 同步最新社区工作流...'
                    : marketSource === 'github_issues' || marketSource === 'github_registry'
                      ? '已拉取远端 GitHub 社区 · 浏览与下载全免费'
                      : '内置精选社区包 + 可联网同步 · 浏览与下载全免费'}
                </span>
                <span className="u-f1" />
                <button type="button" className="zw-btn sm ghost" onClick={loadMarket} disabled={marketLoading}>
                  <ZwIcon name="refresh-cw" size={13} className={marketLoading ? 'zw-spin' : ''} />
                  <span>刷新社区</span>
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
                {marketItems.map((item) => {
                  const isLiked = likedIds.includes(item.id);
                  const displayStars = (item.stars || 0) + (isLiked ? 1 : 0);
                  return (
                    <div
                      key={item.id}
                      className="u-bd u-r14 u-p14 u-flex u-col u-g8 u-surf"
                    >
                      <div className="u-flex u-ac u-g6">
                        <span className="zw-badge">插件</span>
                        <span className="zw-badge">{item.category || '通用'}</span>
                        <span className="u-f1" />
                        <button
                          type="button"
                          className="zw-btn sm ghost"
                          style={{ height: 24, padding: '0 8px', color: isLiked ? 'var(--warm)' : 'var(--text-2)' }}
                          onClick={() => toggleLike(item)}
                        >
                          <ZwIcon name="star" size={12} />
                          <span>{displayStars}</span>
                        </button>
                      </div>
                      <b className="u-fs14">{item.name}</b>
                      <p className="u-m0 u-fs12 u-c3 u-lh155 u-f1">
                        {item.description}
                      </p>
                      <div className="u-flex u-ac u-jb u-mt4">
                        <span className="u-fs11 u-c3">作者：{item.author || '社区'}</span>
                        <button
                          type="button"
                          className="zw-btn sm pri"
                          onClick={async () => {
                            setStatusMsg(`正在安装「${item.name}」...`);
                            try {
                              const res = await window.zaowuAPI.installMarketplaceSop({ item });
                              await onInstalledSop?.(res);
                              setStatusMsg(`已安装 · 载入「${item.name}」`);
                            } catch (err) {
                              setStatusMsg(`安装失败：${err.message}`);
                            }
                          }}
                        >
                          安装使用
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
            </>
          )}

          {statusMsg && (
            <div className="zw-badge acc" style={{ marginTop: 14, height: 'auto', padding: '8px 12px' }}>
              {statusMsg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
