# 造物企业私有协同服务器（`zaowu-server`）

面向团队版与企业版的开源私有部署服务端（Apache-2.0 协议），与造物桌面客户端「局域网主机模式」共用 100% 同构实时协同协议：
- 强制服务端 RBAC 四级角色（`owner` / `editor` / `reviewer` / `viewer`）校验
- 房间口令与会话凭证统一走 HTTP Header / WS 首帧认证消息，禁止出现在 URL Query 中
- WebSocket 握手与认证复用防爆破锁（5 次失败锁定 60 秒）
- 可选 TLS 证书开关、OIDC / 飞书 / 钉钉 / 企业微信 SSO 配置适配器与结构化 JSONL 审计日志
- 海量自定义企业岗位角色、团队共享固定 SOP、岗位待办卡点推送与资产同步

## 快速启动

### 方式一：Node.js 直接启动（无需编译 C++ 扩展）
```bash
cd zaowu-server
npm install --omit=dev
ZAOWU_ROOM_CODE=REPLACE_WITH_12+_CHAR_STRONG_SECRET HOST=0.0.0.0 PORT=19620 npm start
```

### 方式二：Docker Compose 一键部署
```bash
cd zaowu-server
export ZAOWU_ROOM_CODE=REPLACE_WITH_12+_CHAR_STRONG_SECRET
docker compose up -d
```

### 可选企业配置
- `ZAOWU_ADMIN_TOKEN`：指定 `owner` 管理员令牌（未设置时仅首位加入者可成为 `owner`）。
- `TLS_ENABLED=1` + `TLS_CERT_PATH` + `TLS_KEY_PATH`：启用 HTTPS / WSS。
- `SSO_OIDC_*` / `SSO_FEISHU_*` / `SSO_DINGTALK_*` / `SSO_WECOM_*`：启用企业单点登录发现接口（`/api/auth/sso/providers`）。
- `ZAOWU_AUDIT_LOG_PATH`：结构化审计日志输出路径（默认 `<dataDir>/audit.log`）。

启动后在造物桌面端「协同 → 团队私有服务器模式」填入服务器地址（如 `http://192.168.1.100:19620`）与强口令即可全员接入。
