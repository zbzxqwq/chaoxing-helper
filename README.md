# 学习通网课助手（chaoxing-helper）

网页版学习通 / 超星 / 学银在线的 Tampermonkey 用户脚本，配合完整使用说明。

> 私有仓库，仅供本机自用。

## 文件

| 文件 | 说明 |
|---|---|
| `chaoxing-helper.user.js` | 用户脚本本体（v1.3.0），Tampermonkey 直接粘贴安装 |
| `学习通助手-使用说明.md` | 安装步骤、面板功能、故障排查、实测记录 |

## 主要能力

- 深层 iframe 接管视频元素，0.5×–16× 自定义倍速
- 强力倍速锁：劫持 `video.playbackRate` setter，播放器改回 1× 会被丢弃
- 暂停后自动续播、播完自动跳下一节
- PPT / 文档自动下滑翻页
- 未完成提示自动点确定

## 快速开始

1. 浏览器安装 Tampermonkey。
2. 油猴 → 添加新脚本 → **先 Ctrl+A 全选删除模板**，再粘贴 `chaoxing-helper.user.js` 全文，Ctrl+S。
3. 打开学习通课程页，右上角蓝色「速」小球出现即注入成功。

详细步骤与排查看 [学习通助手-使用说明.md](./学习通助手-使用说明.md)。

## 更新方式

本机用 `E:\repos\push-chaoxing-helper.ps1` 一键提交推送（见该脚本头部说明）。