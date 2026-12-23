# Joi 品牌素材

## 桌面与浏览器

桌面品牌按 [J12 角色规格](../design/ui-redesign/spec.md#joi-的形象) 实施。Joi 用金色短发和深绿侧脸保留回眸方向。大头像、消息署名和安装页使用同一轮廓。小尺寸加宽眼睛，密码录入时闭眼，完成设置时微笑。成员另有各自的形状、配色与标志物。

| 使用位置 | 素材与复验方式 |
| --- | --- |
| 首页、群聊、首启 | [ChatIdentity](../src/renderer/ChatIdentity.tsx) 渲染内联 SVG。对照 [首页](../design/ui-redesign/prototypes/index.html#joi) 与 [密码页](../design/ui-redesign/prototypes/index.html#setup) 检查头发、目光、字标及深浅主题。 |
| 窗口、托盘、安装包和 favicon | [应用图标源文件](../resources/branding/icon.svg) 由 [渲染脚本](../scripts/render-app-icon.cjs) 输出为两份 1024 × 1024 PNG。`resources/branding/icon.png` 与 `public/icon.png` 字节一致。 |
| Windows 安装 | [安装页绘制](../scripts/installer-art.cjs) 输出 `packaging/installer-sidebar.bmp`，164 × 314，24 位位图。欢迎页和安装完成页使用系统安装控件。 |
| macOS 安装 | 同一脚本输出 `packaging/dmg.png`，660 × 410。Finder 里应用与 Applications 的图标位置跟随打包配置。 |

执行 `npm run assets:icons` 可复现桌面资源。渲染缓存记录 SVG、安装页绘制脚本和产物的摘要。复验步骤和平台覆盖范围见[桌面复验](../design/ui-redesign/verification.md)。

## G3 人像与字标的保留用途

原 G3「肩侧回眸」见[选定原图](design/joi-avatar-g3-refined.png)和[设计记录](design/joi-portrait-selection.md)。`src/renderer/joi-avatar.png`、`src/renderer/joi-wordmark.svg` 和 `JoiBrand.tsx` 保留给既有入口和移动资源生成。桌面主界面使用上表的 Joi 矢量形象。

## Android 品牌同步

- Flutter 素材：`apps/joi_mobile/assets/joi-portrait.png` 与 `joi-wordmark.png`；配对页和首页使用 `lib/joi_brand.dart`。
- Launcher：五套密度的 `ic_launcher.png` 和 `ic_launcher_foreground.png`；Android 8+ 的自适应 XML 使用森林绿背景与带裁切留白的前景。
- 生成器：`scripts/render-mobile-brand.cjs`，自动作为 Android 构建步骤运行；从桌面已批准素材派生，不重新生图。
- 原 C 版的 [配对页预览](design/joi-android-pairing.png)、[首页预览](design/joi-android-home.png)、[APK 校验](design/joi-android-c-package-verification.md) 作为历史记录保留，不能代表本次最终版的安装包验证。

## 素材验收

- BRAND-01　Joi 的矢量轮廓在安装、密码、连接、首页与群聊中保持一致。用图形和署名同时识别成员，状态变化不改变成员身份。
- BRAND-02　桌面图标边缘透明，两份 PNG 摘要一致。Windows 侧图和 macOS 背景的尺寸符合上表。
- BRAND-03　Android 构建时生成器使用桌面图标作为启动图标源，应用内人像与字标仍取 G3 素材。独立检查五档密度、72dp 人像、108dp 图层与四周 18dp 安全留白。桌面验证不覆盖 APK。

## 初始人像参考生成提示词（历史记录）

```text
Use case: stylized-concept. Asset type: production avatar portrait for a personal desktop assistant named joi, displayed inside a 44–48px circular crop. Create ONE square portrait, no text or lettering. Subject: the fictional holographic companion Joi from Blade Runner 2049, recognizable through her short dark brunette bob with soft bangs, expressive brown eyes, delicate face and gentle intelligent half-smile. A close-up head-and-shoulders portrait facing the viewer, eye contact, adult woman, modest dark clothing barely visible at the bottom. Visual treatment: polished cinematic digital illustration, natural human facial proportions, softly painted photographic detail rather than anime or cartoon. Warm luminous skin, subtle amber light on the face, a delicate cool teal holographic rim on the hair and shoulder edges, only a faint suggestion of transparent holographic light; keep the eyes and facial features crisp and fully opaque so they read when very small. Background: simple uniform deep forest green (#1c4635) matching the existing app brand, no city scene, no interface graphics. Composition: large centered face; complete hair silhouette comfortably inside a central circular safe area; top of hair around 10% from top, chin around 78% from top; slight shoulder silhouette, generous clean corner background outside the circular safe area. Premium, intimate and reassuring companion character. No frame, no circular border baked into the image, no logo, no watermark, no other figures, no busy scan lines, no sexualized pose. Output a square image suitable as a high-quality small profile avatar.
```
