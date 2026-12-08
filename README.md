# fnOS 轻量对象存储（fnos-oss）

[![Version](https://img.shields.io/badge/version-1.0.38-3b7bff)](https://github.com/Contribuv/fnos-oss/releases/tag/v1.0.38)
[![Platform](https://img.shields.io/badge/platform-x86%20%7C%20arm-4d8dff)](#安装)
[![Go](https://img.shields.io/badge/go-1.26%2B-00add8?logo=go&logoColor=white)](https://go.dev/)
[![fnOS](https://img.shields.io/badge/fnOS-1.2.0%2B-1f2937)](#安装)
[![Downloads](https://img.shields.io/github/downloads/Contribuv/fnos-oss/total?label=downloads&color=33c38c)](https://github.com/Contribuv/fnos-oss/releases)

一个可安装到飞牛 fnOS 的单机 S3 兼容对象存储。后端是单个 Go 二进制，管理端内嵌在二进制中、通过飞牛统一网关访问；S3 API 使用独立 TCP 端口，供 rclone、AWS CLI、boto3 等客户端连接。

已提供开源的 [Typecho 对象存储插件](https://github.com/Contribuv/Typecho-fnos-oss)，可以把博客附件直接写入本服务；其他博客、图床或业务系统也可以按开发文档自行对接（标准的 S3 SigV4 + path-style 即可）。

## 功能

- S3 Signature V4：Header 签名与 Presigned URL（GET / PUT）
- `aws-chunked` 流式上传与分块验签
- 存储桶与对象 CRUD、ListObjects V1/V2、前缀/分隔符浏览
- Range 下载、CopyObject、DeleteObjects、CORS
- 分段上传：Create / UploadPart / Complete / Abort / ListParts / ListUploads
- 访问密钥管理（启用、停用、删除、最近使用时间）
- 访问密钥可按存储桶授权，支持只读密钥；未选桶表示全部桶
- 桶策略：`private` / `public-read`（公共读仅允许匿名下载）
- 管理端：概览、存储桶、访问密钥、连接配置、网络安全、反向代理、通用设置、使用说明
- 管理端可将整个存储桶（或当前目录）流式打包为 zip 下载，无需安装客户端
- 文件夹绑定桶只允许 `/vol*` 存储卷下已授权的真实目录，后端统一拦截 `../` 穿越、目录前缀伪装与符号链接绕过
- 管理端使用飞牛统一网关 + 管理员校验，不额外占用 TCP 端口
- 安装向导与“应用中心 → 应用设置”均可修改 S3 端口，保存后自动重启

## 客户端案例

- [Typecho-fnos-oss](https://github.com/Contribuv/Typecho-fnos-oss)：Typecho 附件上传插件，支持直链 / 预签名 / 代理、分段上传与失败回退本地。安装与配置见管理端「开发文档 → 客户端案例」。

除 Typecho 外，任何支持 S3 协议的应用都可以直接接入；自研博客、图床或后台系统可按「开发文档」中的签名、上传与预签名示例实现。

## 界面与访问方式

| 通道 | 地址 | 说明 |
| --- | --- | --- |
| 管理端 | `/app/fnos-oss` | 只能从飞牛桌面/飞牛统一网关进入，校验 `X-Trim-*` 登录态，仅管理员可用 |
| S3 API | `http://NAS_IP:<端口>` | 供 S3 客户端使用，采用 path-style：`http://NAS_IP:9100/桶名/对象键` |

> **重要：TCP 端口不经过飞牛登录校验。**
> 默认只应暴露在可信局域网。需要公网访问时，请自行使用 Lucky、frp 或 Nginx 反向代理到该端口，并启用 HTTPS、访问控制和来源 IP 限制；**不要在路由器上直接把该端口映射到公网**。

## 构建

依赖：

- Go 1.25+（bbolt v1.5.0 的最低要求）
- [fnpack](https://developer.fnnas.com/docs/cli/fnpack/) 1.3.x（带 `cert` 命令的版本；提交上架必须用它签名）
- PowerShell 5.1+（Windows）或 bash（Linux/macOS）

Windows：

```powershell
# 已用 fnpack cert import 导入证书时自动签名，无需额外参数
.\build.ps1 -Fnpack C:\path\to\fnpack.exe
# 或显式指定签名材料
.\build.ps1 -Fnpack C:\path\to\fnpack.exe -Key D:\fnos-signing\developer.key -Cert D:\fnos-signing\developer.crt
# 只构建 x86：.\build.ps1 -Fnpack ... -Arch amd64
# 只编译不打包：.\build.ps1 -SkipFpk
```

Linux / macOS：

```bash
FNPACK=/usr/local/bin/fnpack ./build.sh
# 只构建 x86：ARCHS="amd64:x86" ./build.sh
# 签名（提交上架）：SIGN_KEY=./developer.key SIGN_CERT=./developer.crt ./build.sh
```

输出位于 `dist/`：

- `fnos-oss_1.0.38_x86.fpk` — 供 x86_64 设备安装
- `fnos-oss_1.0.38_arm.fpk` — 供 ARM64 设备安装

应用包含 Linux 原生二进制，飞牛要求 `manifest` 的 `platform` 与实际架构一致（只接受 `x86` / `arm` / `all`，其中 `all` 仅适用于不含架构相关二进制的包），因此同时支持两种设备的方式是**同一版本打两个包**：`pack/manifest` 保留模板值 `platform=x86`，构建脚本在每个架构的暂存目录里把它改写为对应架构，源文件本身不被修改。应用上架或发布时请同时上传两份包，或让 ARM 用户下载 `_arm.fpk`。

Windows 没有 POSIX 权限位，`fnpack` 会把包内文件打成 `0666`。两个构建脚本都会在打包后自动运行 `tools/fixfpk`，把 `cmd/*` 与 `app/fnososs` 修正为 `0755`、其余文件修正为 `0644`，因此在 Windows 上构建的包也可以直接安装，无需回到 Linux 重新打包。

修正权限会重写包内的 `app.tgz`，使 `fnpack` 事先写好的 `META-INF/checksums.json` 与签名失效。因此 Windows 构建流程是“先用 `fnpack build --nosign` 打包 → `fixfpk` 修正权限并重新签名”：`fixfpk` 会按 `fnpack` 的格式重建 `META-INF/checksums.json`、`META-INF/signature.json` 和 `META-INF/developer.crt`。未找到证书时脚本会明确提示“生成未签名包”，这种包只能本地调试，飞牛会拒绝安装。签名格式（`FNPACK-SIGNATURE-V1\n<证书 SHA-256 指纹>\n<checksums.json>`，RSA-SHA256）由 `tools/fixfpk` 的单元测试覆盖。

> 已知问题：fnpack 1.3.3 的 Windows 版本在打包末尾对只读句柄调用 `fsync`，会报 `Compress ... file error : sync ... Access is denied`。可改用 Linux/macOS 打包，或使用已跳过该 `fsync` 的本地副本（`tools/fnpack.exe`，已被 `.gitignore` 忽略）。

## 安装

1. 在飞牛应用中心选择“手动安装”，上传对应架构的 `.fpk`。
2. 安装向导中填写 **S3 TCP 端口**（默认 `9100`，范围 `1024-65535`），并选择已有数据的处理方式：
   - **沿用已有数据（推荐）**：检测到旧数据库时保留全部存储桶、对象与访问密钥；首次安装时创建空数据库。
   - **全新安装（清空现有数据）**：检测到旧数据库时先把旧数据整体备份为 `data.keep-日期时间`，再创建空数据库。
3. 安装完成后，从飞牛桌面打开“轻量对象存储”图标。
4. 进入“访问密钥”页面，复制默认密钥，或为不同客户端新建独立密钥。
5. 在“连接配置”页面查看 Endpoint 与客户端示例。

### 修改端口

飞牛应用中心 → 轻量对象存储 → 应用设置 → 修改“S3 TCP 端口” → 保存。`config_callback` 会重写配置并重启服务，新端口立即生效。请同步更新客户端、反向代理和防火墙规则。

## 客户端配置

通用参数：

```text
Endpoint        http://NAS_IP:9100
Access Key      <管理端创建>
Secret Key      <管理端创建>
Region          us-east-1
Signature       AWS Signature V4
Addressing      Path style（必须）
```

rclone 示例：

```ini
[fnos-oss]
type = s3
provider = Other
access_key_id = <Access Key>
secret_access_key = <Secret Key>
endpoint = http://NAS_IP:9100
region = us-east-1
force_path_style = true
```

```bash
rclone lsd fnos-oss:
rclone copy ./data fnos-oss:mybucket/data
```

AWS CLI 示例：

```bash
export AWS_ACCESS_KEY_ID='<Access Key>'
export AWS_SECRET_ACCESS_KEY='<Secret Key>'
export AWS_DEFAULT_REGION='us-east-1'
aws --endpoint-url http://NAS_IP:9100 s3 ls
```

## 公网访问

### 内置反向代理（可选）

管理端左侧「系统 → 反向代理」可以让应用自己监听一个 HTTPS 入口，直接提供 S3 API，无需再安装 Lucky / Nginx：

- 证书自动读取自飞牛「系统设置 → 证书管理」，用户只需选择一张证书，不需要填写 PEM 路径
- 填写 HTTPS 端口（默认 `9443`，不能与 S3 端口相同）；使用 `443` 时分享链接会省略端口
- 启用后「公网 / 反向代理地址」会自动使用证书域名与端口，无需在设置页手填
- 保存后重启应用生效；应用每 30 秒自动重载证书，续期后无需重新配置
- 该入口的响应会带 `X-Debug-Host`，值为服务端实际收到的 Host，方便排查域名与端口
- 只应把内置入口或原 S3 端口其中一个暴露到公网，不要同时映射

### 外部反向代理（Lucky / Nginx）

1. 准备独立域名（例如 `s3.example.com`）和 HTTPS 证书。
2. 在 Lucky 新建 Web 服务/反向代理：前端 `https://s3.example.com`，后端 `http://127.0.0.1:<S3端口>`。
3. 保留原始路径与 `Host` 头，调大请求体上限以支持大文件上传。
4. 视需要叠加来源 IP 限制或额外认证。管理端始终从飞牛桌面进入，不要通过反向代理暴露。
5. 回到“设置”页，把“公网 / 反向代理地址”填写为 `https://s3.example.com`，分享链接会使用该地址。

## 数据与备份

- 数据目录：`${TRIM_PKGVAR}/data`
  - `meta.db`：bbolt 元数据（桶、对象索引、密钥、设置）
  - `objects/`：对象内容，按对象键的 SHA-256 分片存放
  - `uploads/`、`tmp/`：分段上传与写入临时文件
- 备份建议：管理端“设置 → 备份与恢复”可下载完整备份（`.tar.gz`）或 `meta.db`，也可在同一页面上传恢复；备份在服务运行时流式生成，不需要停机。
- 恢复：上传的恢复包先校验并暂存到 `data/.restore/pending`，**重启应用时**才替换数据。应用会把现有数据移到 `data/.restore/backup-时间`，确认无误后可手动删除，因此恢复可回退。只恢复 `meta.db` 时对象文件不变，索引指向的对象缺失时下载会失败。飞牛环境下页面提供“立即重启并应用”按钮；开发模式需手动重启。
- 卸载：卸载向导可选择“保留数据”（默认：停止服务并删除应用文件，保留数据卷）或“同时删除数据”（永久删除数据目录以及安装时留下的 `data.keep-*` 备份，不可恢复）。

### 迁移到另一台飞牛

`meta.db` 里的密钥是明文存储的，桶、密钥、对象索引都可以随数据目录整体搬走。绑定到飞牛文件夹的桶例外：它记录的是**旧机器的绝对路径**，需要在新机器上重新指向。

1. 旧机停止应用，打包 `TRIM_PKGVAR/data`（SSH：`sudo tar -C /volX/@appdata/fnos-oss -czf /tmp/oss-data.tgz data`）。
2. 新机安装同版本并启动一次，让它建好 `TRIM_PKGVAR`、`TRIM_PKGETC` 和专用应用用户。
3. 新机停止应用，把备份解压覆盖到 `TRIM_PKGVAR/data`，然后修正属主：
   ```bash
   sudo chown -R "$TRIM_USERNAME:$TRIM_GROUPNAME" "$TRIM_PKGVAR"
   ```
4. 启动应用，进入每个绑定目录的桶 → “存储位置”，改成新机器上的实际目录。只改指向，不移动文件。
5. 如果新机的卷路径与旧机一致（都是 `/vol1/...`），第 4 步通常可以跳过。

也可以完全不搬数据目录，改用 `rclone sync` 在新机器上重建：适合跨版本、跨架构或想顺便换布局的情况，代价是需要重新创建访问密钥。

## 开发调试

```bash
# 本地运行（Windows 无 Unix Socket，会跳过网关监听）
OSS_DEV=1 go run ./cmd/ossd \
  --config ./oss.json \
  --admin-addr 127.0.0.1:19101
```

- `OSS_DEV=1` 且请求来自 loopback 时，管理端视为开发管理员。
- 开发时访问 `http://127.0.0.1:19101/app/fnos-oss/`，与前端 `<base href="/app/fnos-oss/">` 保持一致。
- 相关环境变量：`OSS_PORT`、`OSS_SOCKET`、`OSS_SOCKET_GROUP`、`OSS_DATA_DIR`、`OSS_GATEWAY_PREFIX`、`OSS_REGION`、`OSS_LOG_LEVEL`、`OSS_ADMIN_ADDR`。

测试：

```bash
go test ./...
```

## 已知限制

- 单节点存储，无副本、无纠删码、无多租户 IAM/ACL。
- 不支持对象版本控制、生命周期、对象锁、静态网站托管。
- 桶策略只支持 `private` 与 `public-read` 两种。
- 不内置 TLS；公网请通过 Lucky / Nginx 等终止 HTTPS。
- 分段上传的分段大小、最大对象大小受“设置 → 上传限制”约束。
- 管理端依赖飞牛统一网关注入的登录态 Header；网关 Socket 默认属组 `www-data`、权限 `0660`，并只接受飞牛 Web 服务（或 root）连接，直接访问 Socket 会被拒绝。属组无法设置时会回退到 `0666` 并在日志中明确告警。

## 目录结构

```text
cmd/ossd/            服务入口（S3 TCP + 管理端 Unix Socket）
internal/s3/         S3 协议、SigV4、分块上传、Presign
internal/store/      bbolt 元数据 + 文件对象存储
internal/admin/      管理 API、活动日志、上传/下载/分享
internal/webui/      内嵌管理端 SPA（无构建链、无 CDN）
internal/config/     配置加载与环境变量覆盖
pack/                fnOS fpk 打包目录（manifest、wizard、cmd、图标）
tools/genicon/       图标生成器
build.ps1 / build.sh 交叉编译 + fnpack 打包
```

## 更新日志

### v1.0.38 · 2026-12-08

- 开发文档按章节拆成独立卡片，与「使用说明」的版式一致，右侧目录和滚动联动保留
- 开发文档页顶提示与文档内“开始前”内容重复，合并为页顶一条，并附当前 Endpoint 的 `curl -sI` 连通检查
- 下载的开发文档保持不变，仍只保留对接技术内容

<details>
<summary>历史版本</summary>

#### v1.0.37 · 2026-12-08

- 下载的开发文档只保留对接技术内容，自动剔除“开始前”“用 AI 写客户端”“给 AI 助手”等页面提示和截图说明，避免整份交给 AI 时被流程说明误导
- 滚动条改为彻底隐藏，不再占用宽度，页面内容可以真正贴到左右边缘；滚轮、触控和键盘滚动不受影响

#### v1.0.36 · 2026-12-08

- 开发文档第 13 章改为“用 AI 写客户端”：补充下载后交给 AI 的操作步骤、可直接复制的提问模板，以及可保存为 skill 的示例
- 开发文档页新增公网对接前置提示：先用内置反向代理或 frp / nps 打通网络，再开始开发，避免把网络问题误判成签名错误
- 下载的开发文档移除管理端入口、版本号等与客户端无关的信息，只保留对接所需内容

#### v1.0.35 · 2026-12-08

- 「反向代理」页按开关联动：只有勾选“启用内置反向代理”后才显示“飞牛证书”和“运行事件”，启用时隐藏“外部反向代理”卡片，避免两套方案同时出现
- 开发文档第 13 章标题改为“AI 辅助对接”，目录同步更新
- 「下载 Markdown」按钮改为「下载开发文档」，页面说明与下载提示同步调整

#### v1.0.34 · 2026-12-08

- 侧栏「对接案例」改为独立页面，不再跳转到开发文档锚点；开发文档内仍保留 Typecho 插件案例，两处内容一致
- 侧栏重新分组：概览、存储桶、访问密钥归入“存储管理”，连接配置、反向代理、网络安全归入“连接与网络”，通用设置等归入“系统”
- 精简重复信息：「通用设置」移除与连接配置重复的“连接与地址”卡片，公网 / 反向代理地址移到「反向代理 → 外部反向代理」，CORS 与上传限制合并为一张卡片
- 滚动条默认完全隐藏，只有滚动时短暂显示、停止 0.9 秒后自动收回，悬停滑块仍可拖动
- 「开发文档」页面改为直接渲染客户端对接文档（S3 API），与「下载开发文档」共用同一份内容，不再混入源码结构、构建发布等二次开发说明
- 对接文档重写为 13 章：连接参数、Python/Node/Go/PHP/Java/awscli 示例、支持的操作、桶与对象语义、权限、CORS、预签名、分段上传、反向代理、错误码、常见客户端配置、验收清单与给 AI 的实现提示；下载时自动填入当前实例地址，可直接交给 AI 生成对接代码
- 修复连接配置页只读参数行（签名版本、寻址方式、传输加密）没有复制按钮导致右对齐错位的问题，数值与带按钮的行落在同一条竖线上
- 修复并排卡片高度不齐的问题：双栏卡片恢复等高，顶部和底部对齐，正文撑满剩余高度
- 修复 README 历史版本折叠区重复嵌套 `<details>` 的问题

#### v1.0.33 · 2026-12-08

- 管理端以 iframe 嵌入飞牛桌面时不再显示系统宽滚动条：全局改为透明轨道 + 半透明圆角滑块，兼容 Firefox 与 WebKit
- 概览页访问日志的请求列默认省略，悬停可查看完整方法与路径；表格固定列宽，不再产生横向滚动条
- 手机上访问日志隐藏耗时列，请求路径自动换行完整显示，避免左右滑动
- 「连接配置 → 客户端示例」默认使用 `<ACCESS_KEY_ID>` / `<SECRET_KEY>` 占位符，真实密钥需点击“显示密钥”后才填入，避免截图或共享页面时泄露
- 修复卡片内容与 `card-body` 内间距不对齐的问题：列表首行/末行不再叠加额外留白
- 分享弹窗中的“复制链接”按钮改为左对齐
- 侧栏新增“对接案例”，点击直达开发文档的客户端案例章节

#### v1.0.32 · 2026-12-07

- 修复文件绑定存储桶的路径校验：桶根只能是 `/vol*` 存储卷下已存在的真实目录，且必须位于飞牛「应用设置 → 可访问文件」已授权范围内；`/tmp`、`/etc` 等系统路径和未授权目录一律拒绝
- 建桶和改绑不再自动创建目录；目录必须事先存在且应用用户可写，避免通过接口创建任意系统目录
- 列表前缀包含 `.`、`..` 段时直接拒绝，修复通过前缀穿越列出桶外系统文件的问题
- 每次文件读写、删除、列表和用量统计前重新解析桶根并校验授权；逐级 `Lstat` 拒绝符号链接，桶根被替换为符号链接时立即失效
- 后端启动时合并 `TRIM_DATA_ACCESSIBLE_PATHS` 与 `trim.file.getSharedAccessibleFolders`，建桶/改绑前自动刷新授权，只保留 `/vol*`
- 管理端对未授权目录返回 `403` 并提示到「可访问文件」授权；S3 对应返回 `AccessDenied`

#### v1.0.31 · 2026-12-06

- 修复在飞牛「应用设置 → 可访问文件」中新增文件夹授权后应用意外停止、需要手动启动的问题
- `config_init` 在未提供 `wizard_port` 的授权变更中不再误报「请填写 S3 TCP 端口」
- `config_callback` 对无端口变更改为幂等启动服务，权限更新后应用保持运行

#### v1.0.30 · 2026-12-06

- 修复正式环境恢复备份后点“立即重启并应用”提示“当前环境无法自动重启”的问题：飞牛的 `TRIM_APPDEST` 指向应用 target 目录（`/volX/@appcenter/fnos-oss`），其中不含生命周期脚本；现在改为定位 `/var/apps/{appname}/cmd/main`
- `cmd/main` 启动时把自身真实路径写入 `TRIM_PKGVAR/restart-script`，管理端优先使用该路径，安装目录布局变化时仍可自动重启
- 对记录的脚本路径增加校验，只接受 `/var/apps/*/cmd/main`，避免恢复包写入的路径被执行
- 新增自动重启路径解析的单元测试

#### v1.0.23 · 2026-12-06

- 管理端支持点击对象名称直接预览图片、视频与 PDF，视频可拖动进度（Range 流式读取，不预先下载整包）
- 预览浮窗支持上一个/下一个、键盘左右方向键切换、Esc 关闭，并保留下载入口
- 对象下载接口补充安全响应头：图片/视频/PDF 之外的类型强制下载，禁止 MIME 嗅探，SVG 以 `sandbox` 方式打开，避免通过 S3 上传的 HTML 在管理端同源执行脚本
- 设置页“外观”改为自定义分段控件，不再使用原生下拉框
- 反向代理改为独立页面：自动读取飞牛系统证书，只需选择证书并填写 HTTPS 端口；启用后自动接管公网地址，证书续期自动重载
- 侧栏“设置”更名为“通用设置”，新增“使用说明”页：按当前端口讲解局域网连接、内置反代、Lucky / Nginx、frp 与 nps 穿透，面向首次使用的用户
- 修复浅色主题下代码块仍显示为深色的问题，代码块配色现在跟随主题
- 侧栏文案统一为 4 字（“网络与安全”改为“网络安全”）；网络安全页改为“访问路径 + 公网入口 + 上线检查”，不再重复反向代理页的 Lucky 教程；通用设置页移除重复的反向代理入口，并在页尾补充保存按钮
- “开发文档”从浮窗改为与“使用说明”一致的单页（`#/docs`），移动端目录改为可折叠；分享链接改为多行完整显示，不再单行省略
- 反向代理页新增“运行事件”：只记录内置 HTTPS 入口的启动、证书加载与热重载、监听故障，不展示逐条访问请求；同时移除 HTTPS 入口卡片里重复的“重启应用生效”按钮
- 使用说明与开发文档的目录支持点击高亮与滚动联动；nps 章节只讲 NAS 客户端如何对接，不再展示 nps 服务端管理后台
- 分享链接弹窗新增关闭按钮，复制按钮移到链接下方单独一行，并调整帮助文字与分隔线间距；重启确认弹窗补充标题与按钮之间的留白；存储桶详情页的返回面包屑与标题左对齐
- HEIC / HEIF 文件点击时给出“浏览器无法在线预览”的说明并引导下载；管理端上传时按扩展名补全 Content-Type
- 修复连接配置页 Endpoint 行缺少图标、卡片圆角被整行背景覆盖的问题
- 构建流程恢复开发者证书签名：先无签名打包，修正权限后由 `fixfpk` 重建 `META-INF` 并签名，避免安装包因签名缺失被飞牛拒绝

#### v1.0.22 · 2026-12-03

- 应用包改用开发者证书签名（由 fnOS App Center CA 签发），安装与升级时可通过 fnOS 签名校验
- 打包工具升级至 fnpack 1.3.x；Windows 流程改为“无签名打包 → 修正文件权限 → 重新签名”，修复 `fixfpk` 改写 `app.tgz` 后签名失效的问题
- 新增签名自动化测试，覆盖 `checksums.json` 与 RSA 签名格式

#### v1.0.21 · 2026-11-30

- 安装向导新增已有数据处理方式：沿用旧数据库或全新安装（旧数据自动备份为 `data.keep-*`）
- 卸载向导新增“保留数据 / 同时删除数据”选择，默认保留
- 设置页支持上传恢复备份：自定义文件选择区（支持拖拽），校验后暂存，重启应用生效，旧数据自动保留可回退
- 概览的安全提示改为持久“不再提示”，不再因重新打开页面而出现
- 侧栏新增“意见反馈”，一键打开项目页评论区（新窗口），不嵌入第三方页面
- 管理端静态资源按版本加载，升级后不再因浏览器缓存看到旧界面；修复恢复区对齐与反馈页移动端布局

#### v1.0.20 · 2026-11-17

- 文档示例改用占位值，移除真实的访问密钥、公网地址与桶名
- 修复开发文档中 Lucky 配置截图的红色叉号，改为中性灰删除图标

#### v1.0.19 · 2026-11-16

- 统一输入框、下拉框与行内按钮高度（36px），“选择目录”按钮不再比左侧输入框矮一截

#### v1.0.18 · 2026-11-16

- 修复弹窗内表单字段缺乏间距、标签与说明文字挤在一起的问题
- 修复在飞牛目录选择器里点“取消”后误报“仅管理员可进行此操作”

#### v1.0.17 · 2026-11-16

- README 与应用描述明确说明：可直接对接 Typecho 博客，也可按开发文档自行接入博客、图床等应用

#### v1.0.16 · 2026-11-16

- 开发文档「客户端案例」按 Typecho 插件实际实现更新：安装、配置项、三种访问方式与注意事项

#### v1.0.15 · 2026-11-16

- 开发文档新增「客户端案例」：Typecho 博客对接示例
- README 增加客户端案例入口

#### v1.0.14 · 2026-11-16

- 访问密钥改为**单选绑定一个存储桶**，需要访问全部桶时保持“全部桶”
- 密钥范围改用桶名徽标展示，移动端同步适配
- README 新增版本徽标与更新日志

#### v1.0.13 · 2026-11-16

- 移动端汉堡按钮触控区域提升到 36px，抽屉打开时隐藏失效按钮
- 移动端顶栏移除 `backdrop-filter`，修复点击与滚动时的闪烁

#### v1.0.12 · 2026-11-16

- 移动端访问密钥改为卡片布局，不再把表格压成竖排
- 修复长 Access Key / Secret Key 与范围文字溢出
- 移动端弹窗内边距与勾选列表对齐优化

#### v1.0.11 · 2026-11-16

- 访问密钥支持按存储桶授权与只读权限
- `ListBuckets` 与预签名链接按密钥范围过滤
- 管理端支持创建与编辑密钥范围

#### v1.0.10 · 2026-11-16

- 修复移动端卡片撑破视口导致的整页横向溢出

#### v1.0.8 · 2026-11-16

- 顶栏外观按钮支持浅色 / 深色 / 跟随系统三态循环
- 浅色主题侧栏跟随配色，修复移动端用户胶囊

#### v1.0.5 · 2026-11-16

- 界面细节与稳定性修复

#### v1.0.4 · 2026-11-15

- 修复分享链接与长文本横向溢出
- 新增私有桶预签名 URL 网页对接文档
- 修复管理端无尾斜杠访问时页面空白

#### v1.0.1 · 2026-11-15

- 首个公开版本：S3 兼容对象存储、管理端、飞牛打包

</details>
