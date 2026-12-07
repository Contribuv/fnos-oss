# fnos-oss 客户端对接文档（S3 API）

> 轻量对象存储（fnos-oss）——可安装到飞牛 fnOS 的单机 S3 兼容对象存储。
> 本项目仓库：https://github.com/Contribuv/fnos-oss

<!-- web-only -->
> **开始前**：如果客户端要从公网访问，请先通过内置反向代理，或 Lucky / Nginx / frp / nps 暴露 S3 端口并启用 HTTPS。确认 `curl -sI {{ENDPOINT}}/` 能收到响应（返回 403 也说明网络已通）后再开始写代码，避免把网络问题误判成签名错误。
<!-- /web-only -->

> **对接参数与硬性约束**
>
> - Endpoint：`{{ENDPOINT}}`
> - 局域网 Endpoint：`{{LAN_ENDPOINT}}`
> - Region：`{{REGION}}`
>
> 生成代码时必须遵守：
>
> 1. 使用 AWS Signature V4（不要用 SigV2）；
> 2. 必须开启 path-style（`forcePathStyle` / `addressing_style: path` / `use_path_style_endpoint`）；
> 3. Endpoint 必须带协议和端口，不要附加 `/app/fnos-oss`；
> 4. Region 填 `{{REGION}}`（服务端不校验，但多数 SDK 要求填写）；
> 5. Secret Key 只能放在服务端；浏览器端只使用预签名 URL 或经业务后端代理；
> 6. 对象键按 `/` 分段，禁止空段、`.`、`..` 和以 `/` 结尾的键。
>
> 服务不支持：版本控制、生命周期、对象锁、静态网站托管、Bucket Notification、S3 Select、多账号 IAM/ACL、跨节点复制。

## 1. 连接参数

| 参数 | 值 | 说明 |
| --- | --- | --- |
| Endpoint | `{{ENDPOINT}}` | 浏览器与客户端都能访问的地址，必须含端口 |
| 局域网 Endpoint | `{{LAN_ENDPOINT}}` | 仅内网可用，HTTP |
| Region | `{{REGION}}` | 任意值都能工作，建议统一 |
| 签名版本 | AWS Signature V4 | 不支持 SigV2 |
| 寻址方式 | path-style | 必须开启 |
| Access Key / Secret Key | 在管理端“访问密钥”创建 | 密钥可限定桶范围或只读 |

Endpoint 形如 `http://192.168.1.10:9100` 或 `https://s3.example.com:9443`。公网访问必须使用 HTTPS，否则密钥、签名和对象内容都会明文传输。

## 2. 快速开始

### 2.1 Python（boto3）

```python
import boto3
from botocore.config import Config

s3 = boto3.client(
    "s3",
    endpoint_url="{{ENDPOINT}}",
    aws_access_key_id=AK,
    aws_secret_access_key=SK,
    region_name="{{REGION}}",
    config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
)

s3.create_bucket(Bucket="demo")
s3.upload_file("photo.jpg", "demo", "photos/photo.jpg")
print(s3.list_objects_v2(Bucket="demo", Prefix="photos/"))
```

### 2.2 Node.js（@aws-sdk/client-s3）

```js
import { S3Client, PutObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "{{REGION}}",
  endpoint: "{{ENDPOINT}}",
  forcePathStyle: true,
  credentials: { accessKeyId: AK, secretAccessKey: SK },
});

await s3.send(new PutObjectCommand({
  Bucket: "demo",
  Key: "photos/a.jpg",
  Body: buf,
  ContentType: "image/jpeg",
}));

const list = await s3.send(new ListObjectsV2Command({ Bucket: "demo", Prefix: "photos/" }));
```

### 2.3 Go（aws-sdk-go-v2）

```go
cfg, _ := config.LoadDefaultConfig(ctx,
    config.WithRegion("{{REGION}}"),
    config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(AK, SK, "")),
)
client := s3.NewFromConfig(cfg, func(o *s3.Options) {
    o.BaseEndpoint = aws.String("{{ENDPOINT}}")
    o.UsePathStyle = true
})

_, err := client.PutObject(ctx, &s3.PutObjectInput{
    Bucket: aws.String("demo"),
    Key:    aws.String("photos/a.jpg"),
    Body:   bytes.NewReader(data),
})
```

### 2.4 PHP（aws/aws-sdk-php）

```php
$s3 = new Aws\S3\S3Client([
    'version' => 'latest',
    'region' => '{{REGION}}',
    'endpoint' => '{{ENDPOINT}}',
    'use_path_style_endpoint' => true,
    'credentials' => ['key' => AK, 'secret' => SK],
]);

$s3->putObject(['Bucket' => 'demo', 'Key' => 'photos/a.jpg', 'Body' => $data]);
```

### 2.5 Java（AWS SDK for Java v2）

```java
S3Client s3 = S3Client.builder()
    .endpointOverride(URI.create("{{ENDPOINT}}"))
    .region(Region.of("{{REGION}}"))
    .credentialsProvider(StaticCredentialsProvider.create(
        AwsBasicCredentials.create(AK, SK)))
    .forcePathStyle(true)
    .build();

s3.putObject(b -> b.bucket("demo").key("photos/a.jpg"), RequestBody.fromFile(file));
```

### 2.6 curl（已安装 awscli 时最省事）

```bash
export AWS_ACCESS_KEY_ID=AK
export AWS_SECRET_ACCESS_KEY=SK
export AWS_DEFAULT_REGION={{REGION}}

aws --endpoint-url {{ENDPOINT}} s3 ls
aws --endpoint-url {{ENDPOINT}} s3 mb s3://demo
aws --endpoint-url {{ENDPOINT}} s3 cp ./a.jpg s3://demo/photos/a.jpg
aws --endpoint-url {{ENDPOINT}} s3 presign s3://demo/photos/a.jpg --expires-in 900
```

## 3. 支持的操作

| 需求 | S3 操作 | 备注 |
| --- | --- | --- |
| 列桶 | `ListBuckets` | 受限密钥只返回授权桶 |
| 建桶 | `CreateBucket` | 受限密钥不允许 |
| 删桶 | `DeleteBucket` | 桶必须为空 |
| 上传 | `PutObject` | 建议带 `Content-Type` |
| 下载 | `GetObject` | 支持 `Range` |
| 浏览目录 | `ListObjectsV2` / `ListObjects` | `Prefix` + `Delimiter=/` |
| 删除单个 | `DeleteObject` | 返回 204 |
| 批量删除 | `DeleteObjects` | POST `?delete`，XML body |
| 复制 | `CopyObject` | 请求头 `x-amz-copy-source` |
| 分段上传 | Create / UploadPart / Complete / Abort / ListParts | 单片 1 MiB ~ 5 GiB |
| 桶策略 | `GetBucketPolicy` / `PutBucketPolicy` | `private` / `public-read` |
| 跨域配置 | `GetBucketCors` / `PutBucketCors` | 浏览器直传需要 |
| 临时链接 | 预签名 GET / PUT | 1 ~ 604800 秒 |

不支持：版本控制、生命周期、对象锁、静态网站托管、Bucket Notification、S3 Select、多账号 IAM/ACL、跨节点复制、分段复制（`x-amz-copy-source-range`）。

## 4. 桶与对象语义

### 4.1 两种桶

| 模式 | 对象的实际位置 | 说明 |
| --- | --- | --- |
| 内部（默认） | 应用数据目录 | 由 fnos-oss 管理，备份随应用走 |
| 绑定飞牛文件夹 | 飞牛共享目录里的真实文件 | 在管理端建桶时选择目录，可直接用文件管理器查看 |

绑定文件夹的桶对客户端完全透明：接口、签名、列表行为一致，只是对象在 NAS 上就是一个普通文件。

### 4.2 对象键规则

- 按 `/` 分段，禁止空段、`.`、`..`，禁止以 `/` 结尾；
- 允许中文、空格等 UTF-8 字符，客户端负责 URL 编码（每段编码，保留 `/`）；
- 同一路径不能既是目录又是对象，冲突返回 `409 KeyConflict`；
- 删除对象后会自动清理空目录，但不会越过桶根；
- 绑定文件夹的桶会逐级拒绝符号链接，避免越权读写。

### 4.3 Content-Type 与 ETag

- `PutObject` 的 `Content-Type` 会被保存并在 `GetObject` 时返回，建议客户端显式设置；
- 内部模式的 ETag 是内容摘要；绑定文件夹模式按文件大小与修改时间生成伪 ETag；
- `If-Match` / `If-None-Match` 条件请求未实现，不要依赖。

## 5. 权限与公共读

访问密钥在管理端创建，可设置：

| 设置 | 行为 |
| --- | --- |
| 不限定桶 | 可访问全部桶，可建桶、删桶、改策略 |
| 限定桶 | 只能读写指定桶，`ListBuckets` 也只返回这些桶 |
| 只读 | 只允许 GET / HEAD，写操作返回 `403 AccessDenied` |

桶策略：

- `private`（默认）：所有请求必须签名；
- `public-read`：匿名 `GET` / `HEAD` 对象可用，适合图床、静态资源；匿名 `PUT`、列桶、删除一律拒绝。

公共读只对“带对象键的 GET/HEAD”生效，`GET /bucket?list-type=2` 仍然需要签名。

## 6. CORS（浏览器直传）

浏览器直接从网页上传或读取对象时，需要配置 CORS。可以在管理端“通用设置 → 跨域与上传限制 → 允许的来源”按行填写域名，也可以用 `PutBucketCors`。

```json
{
  "CORSRules": [{
    "AllowedOrigins": ["https://blog.example.com"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }]
}
```

生产环境不要使用 `*`，尤其是允许 `PUT` 时。浏览器直传必须使用后端签发的预签名 URL，页面里不能出现 Secret Key。

## 7. 预签名 URL

私有桶的裸链接返回 `403 AccessDenied`，网页必须使用临时签名 URL。签名在本地用 HMAC 计算，不需要额外请求 NAS。

### 7.1 参数

| 项 | 值 |
| --- | --- |
| endpoint | `{{ENDPOINT}}`，必须与浏览器实际访问的地址完全一致（含端口） |
| region | `{{REGION}}` |
| 寻址方式 | path-style |
| 有效期 | 1 ~ 604800 秒，页面展示建议 300 ~ 900 秒 |

### 7.2 生成示例

Node.js：

```js
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const s3 = new S3Client({
  region: "{{REGION}}",
  endpoint: "{{ENDPOINT}}",
  forcePathStyle: true,
  credentials: { accessKeyId: AK, secretAccessKey: SK },
});

const url = await getSignedUrl(
  s3,
  new GetObjectCommand({ Bucket: "demo", Key: key }),
  { expiresIn: 600 }
);
```

Python：

```python
url = s3.generate_presigned_url(
    "get_object",
    Params={"Bucket": "demo", "Key": key},
    ExpiresIn=600,
)
```

上传用的预签名（PUT）同理，把 `GetObjectCommand` 换成 `PutObjectCommand`，或 `generate_presigned_url("put_object", ...)`。

### 7.3 前端使用

```js
const { url } = await fetch("/api/file-url?key=" + encodeURIComponent(key))
  .then((r) => r.json());
img.src = url;
```

- 链接过期或加载失败时重新请求业务后端；
- 数据库只保存对象键，不保存签名 URL；
- 批量列表一次签完，不要每张图单独请求；
- 签名 URL 在有效期内等同公开，谁拿到都能访问，用户级权限必须在业务后端判断。

### 7.4 签名匹配的三个前提

1. `endpoint` 与浏览器地址一致，包括端口；
2. 反向代理保留原始 `Host`（含端口），不要改成后端地址；
3. 只签 `host`，不要附加 `content-type`、`acl` 等参数；URL 中任何字符变化都会 `SignatureDoesNotMatch`。

## 8. 分段上传

```text
POST   /bucket/key?uploads                    → UploadId
PUT    /bucket/key?partNumber=N&uploadId=...  → ETag
POST   /bucket/key?uploadId=...               → Complete，body 为 <CompleteMultipartUpload>
DELETE /bucket/key?uploadId=...               → Abort
GET    /bucket/key?uploadId=...               → ListParts
```

- 分片号 1 ~ 10000，单片建议 ≥ 5 MiB（最后一片可更小，SDK 通常强制）；
- `CompleteMultipartUpload` 中的 ETag 不要带双引号；
- 分片必须按升序提交，且包含所有已上传分片，否则返回 `InvalidPart` / `InvalidPartOrder`；
- 失败或超时先 `AbortMultipartUpload`，避免残留分片占用磁盘；
- 单片大小受管理端“单对象最大大小”限制，0 表示不限制。

示例（boto3）：

```python
mp = s3.create_multipart_upload(Bucket="demo", Key="video/big.mp4")
parts = []
with open("big.mp4", "rb") as f:
    for i, chunk in enumerate(iter(lambda: f.read(16 * 1024 * 1024), b""), start=1):
        r = s3.upload_part(Bucket="demo", Key="video/big.mp4",
                           UploadId=mp["UploadId"], PartNumber=i, Body=chunk)
        parts.append({"PartNumber": i, "ETag": r["ETag"]})
s3.complete_multipart_upload(Bucket="demo", Key="video/big.mp4",
                             UploadId=mp["UploadId"], MultipartUpload={"Parts": parts})
```

## 9. HTTPS 与反向代理

### 9.1 内置反向代理

管理端“连接与网络 → 反向代理”可以直接启用一个 HTTPS 入口，证书来自飞牛“系统设置 → 证书管理”：

1. 选择证书，填写 HTTPS 端口（默认 9443，使用 443 时链接省略端口）；
2. 保存后重启应用生效；
3. 启用后“公网 / 反向代理地址”自动变成证书域名，分享链接和预签名都会使用该地址。

### 9.2 外部反向代理

Nginx 关键配置：

```nginx
server {
    listen 443 ssl;
    server_name s3.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 0;          # 不限制请求体
    proxy_http_version 1.1;
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:9100;
        proxy_set_header Host $http_host;   # 必须保留端口
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

- 用 `$http_host`，不要用 `$host`（会丢端口，导致预签名失败）；
- 客户端遇到 `SignatureDoesNotMatch` 时，先核对服务端实际收到的 Host；
- 只暴露一个入口（内置反代或外部反代），不要同时映射；

Lucky 的配置同理：Web 服务 → 添加子规则，前端填域名并开启 HTTPS，后端填 `http://127.0.0.1:9100`，开启路径透传，并关闭“使用目标地址 Host 请求头”。

<!-- web-only -->
![Lucky 高级设置：HTTP 后端请求头与自定义配置](lucky-host.svg)

图中同时演示了「后端请求头」和「自定义配置」两种写法，实际配置任选一种即可。
<!-- /web-only -->

## 10. 错误码

服务端返回 S3 风格 XML：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<Error>
  <Code>SignatureDoesNotMatch</Code>
  <Message>The request signature we calculated does not match the signature you provided.</Message>
  <Resource>/demo/photos/a.jpg</Resource>
  <RequestId>...</RequestId>
</Error>
```

| HTTP | Code | 常见原因 |
| --- | --- | --- |
| 400 | `RequestTimeTooSkewed` | 客户端与服务端时间偏差过大 |
| 400 | `InvalidArgument` | 参数非法，如分片号越界 |
| 400 | `InvalidPart` / `InvalidPartOrder` | ETag 不匹配或分片顺序错误 |
| 400 | `EntityTooLarge` | 超过单对象或单请求限制 |
| 403 | `AccessDenied` | 私有桶裸访问、密钥无权限、只读密钥写操作 |
| 403 | `SignatureDoesNotMatch` | Host、端口、路径或查询参数与签名不一致 |
| 403 | `InvalidAccessKeyId` | Key 不存在或已停用 |
| 404 | `NoSuchKey` | 对象不存在 |
| 404 | `NoSuchBucket` | 桶不存在 |
| 404 | `NoSuchUpload` | UploadId 不存在或已结束 |
| 409 | `KeyConflict` | 路径已被目录或文件占用 |
| 501 | `NotImplemented` | 使用了未实现的操作 |

处理建议：按 XML 里的 `<Code>` 分支，而不是只看 HTTP 状态码；`AccessDenied` 与 `SignatureDoesNotMatch` 的区别决定是改权限还是改 Host/时间。

## 11. 常见客户端配置

### 11.1 rclone

```ini
[fnos-oss]
type = s3
provider = Other
access_key_id = AK
secret_access_key = SK
endpoint = {{ENDPOINT}}
region = {{REGION}}
force_path_style = true
```

```bash
rclone lsd fnos-oss:
rclone copy ./data fnos-oss:demo/data
rclone mount fnos-oss:demo Z: --vfs-cache-mode writes
```

### 11.2 AWS CLI

```bash
aws --endpoint-url {{ENDPOINT}} s3 ls
aws --endpoint-url {{ENDPOINT}} s3 cp ./a.jpg s3://demo/photos/a.jpg
```

### 11.3 S3 Browser / Cyberduck

- Endpoint 填 `{{ENDPOINT}}`，不要带 `/app/fnos-oss`；
- 必须勾选 “Path style / 路径风格寻址”；
- Region 填 `{{REGION}}`；
- 使用 HTTP 时关闭 “SSL/TLS”。

### 11.4 PicGo / 图床

- 选择 S3 兼容插件；
- Endpoint、Region、Bucket、AK/SK 同上；
- 自定义域名填“公网 Endpoint + 桶名”，或保持公共读使用直链；
- 私有桶请使用预签名或由业务后端代理。

### 11.5 Typecho 博客插件

开源插件：<https://github.com/Contribuv/Typecho-fnos-oss>

- 适用 Typecho 1.3.x，PHP 7.4+，需要 `curl` 扩展；
- 支持直链、预签名、代理三种访问方式，大于 64 MB 自动分段（单段 16 MB）；
- 配置项与 Endpoint 规则同上，安装后点“测试连接”自检。

## 12. 对接验收清单

- [ ] `ListBuckets` 返回授权范围内的桶
- [ ] `CreateBucket` 成功（受限密钥应被拒绝）
- [ ] `PutObject` 上传 JPG / PNG，`Content-Type` 正确
- [ ] `GetObject` 能下载，并支持 `Range: bytes=0-1023`
- [ ] `ListObjectsV2` 的 `Prefix` 与 `Delimiter=/` 行为正确
- [ ] `DeleteObject` 与 `DeleteObjects` 正常
- [ ] `CopyObject` 能复制到另一个键
- [ ] 预签名 GET 在有效期内可访问，过期后返回 403
- [ ] ≥ 100 MiB 文件分段上传成功，ETag 校验一致
- [ ] `public-read` 桶匿名 GET 成功，`private` 桶裸链返回 403
- [ ] 浏览器直传的 CORS 预检通过（`OPTIONS` 返回 204）
- [ ] 20 个并发上传 / 下载不报错

<!-- web-only -->
## 13. 用 AI 写客户端

这一章讲怎么把文档交给 AI，让它按统一约束生成可用的客户端代码。

### 13.1 操作步骤

1. 下载本文档。文件里的 Endpoint、局域网地址和 Region 已经填好，不需要手工替换。
2. 打开支持长上下文的 AI，把整份 Markdown 上传或粘贴进去。
3. 用一句话说明你要实现什么，例如“用 Node.js 写一个图片上传接口，上传到 photos 桶，返回 10 分钟有效的下载链接”，或“把现有 PHP 系统的附件存储从本地磁盘改成 fnos-oss，保持原来的 URL 结构”。
4. 如果 AI 的代码没有开启 path-style、把 Secret Key 写进前端、或用了 SigV2，直接把第 1 章的约束发给它要求修正。
5. 按第 12 章的验收清单自测。

### 13.2 提问模板（可直接复制）

```text
你是一名熟悉 AWS S3 的后端工程师。请先完整阅读我提供的 fnos-oss 客户端对接文档，再按以下要求生成代码。

技术栈：<例如 Node.js 20 + Express>
业务目标：<例如 上传图片到 demo 桶，返回 10 分钟有效的预签名下载链接>

必须遵守：
1. 使用 AWS Signature V4，开启 path-style；
2. Endpoint 使用文档里给出的地址，不要附加 /app/fnos-oss；
3. Secret Key 只放在服务端，浏览器端只使用预签名 URL；
4. 大文件使用分段上传，单片不小于 5 MiB；
5. 错误按响应 XML 里的 <Code> 分支处理，不要只看 HTTP 状态码。

输出：完整可运行代码、依赖安装命令、环境变量示例、自测步骤。
不要输出 fnos-oss 自身的源码、构建或发布相关内容。
```

### 13.3 保存为可复用的 skill

如果使用的 AI 支持自定义指令或 skill，可以把下面这段保存为 `fnos-oss-client.md`，之后每次只需补充业务目标：

```markdown
---
name: fnos-oss-client
description: 使用 fnos-oss 的 S3 API 编写客户端或业务系统对接代码
---

当用户要求对接 fnos-oss 时：

1. 先确认技术栈与业务目标；
2. 使用 AWS Signature V4，并开启 path-style；
3. Endpoint 从用户提供的文档读取，不要猜测；
4. Secret Key 只放服务端，前端只用预签名 URL；
5. 大文件使用分段上传，单片不小于 5 MiB；
6. 输出完整代码、依赖、环境变量与自测步骤；
7. 不讨论 fnos-oss 自身的源码、构建和发布。
```

### 13.4 实现顺序

- 先实现“上传、下载、列表、删除、预签名”五个接口，再补分片与批量删除；
- 生成代码后先用 `ListBuckets`、`PutObject`、`GetObject` 做冒烟测试；
- 所有错误按 XML `<Code>` 分支处理，不要只判断 HTTP 状态码；
- 业务后端保存对象键，不保存签名 URL；前端通过后端拿链接；
- 上传时显式设置 `Content-Type`，下载时保留服务端返回的 `Content-Type`；
- 给用户展示进度时，按分片粒度更新，不要等整个文件传完；
- 大文件失败重试只重传失败的分片；
- Endpoint 是 `{{ENDPOINT}}`，不要写成管理端地址。
<!-- /web-only -->
