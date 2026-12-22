# 安全策略（Security Policy）

## 报告安全漏洞
如果你发现以下高危安全问题，请**不要**直接在公开 Issue 中披露细节：
- 本地文件目录穿越 / 任意命令执行 / 扩展沙盒逃逸
- SSRF（参考 URL 抓取绕过内网隔离）
- API Key / Bearer Token 在日志、导出包或诊断报告中的明文泄露

请通过 GitHub Security Advisory（`Security → Advisories → Report a vulnerability`）提交私密报告，我们将在 48 小时内响应并致谢。

## 安全红线与隐私承诺
- 造物为纯本地优先桌面软件，API Key 仅保存在本机隔离配置中，不经手任何第三方中转抽成服务器。
- 软件内置「一键复制脱敏诊断」功能，默认物理正则抹除 `sk-*`、`AIza*`、`Bearer *` 及本机用户目录路径。
- 本机热扩展强制运行在受控沙盒与白名单权限边界内，默认禁用 `fs`、`child_process`、`net` 等高危系统模块。
