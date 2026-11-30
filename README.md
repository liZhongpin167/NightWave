# 夜航 NightWave

[简体中文](README.md) | [English](README.en.md)

夜航是一个网络自托管音乐播放器：浏览器负责播放和交互，Python 服务读取音乐目录、提供音频分段传输，并保存曲库元数据和自建歌单。它适合部署在 NAS、Debian/Linux 电脑、迷你主机及支持 Docker Linux 容器的设备上。

为自己的音乐收藏，留一片流动的夜色。

当前源码版本：**6.0.0**。本版包含四主题播放器、流彩悬浮胶囊、专辑结束随机漫游，以及远程曲库完整索引更新。流彩玻璃支持背景亮度与模糊调节，当前版本已移除联网补齐功能。

## 界面预览

点击图片查看原图。以下是实际界面截图，曲目和封面仅用于展示播放器效果。

<table>
<tr>
<td width="50%" valign="top"><strong>曲库首页</strong><br><br><a href="docs/images/library-home.png"><img src="docs/images/library-home.png" alt="曲库首页" width="100%"></a></td>
<td width="50%" valign="top"><strong>封面与滚动歌词</strong><br><br><a href="docs/images/player-lyrics.png"><img src="docs/images/player-lyrics.png" alt="封面与滚动歌词" width="100%"></a></td>
</tr>
<tr>
<td width="50%" valign="top"><strong>流彩玻璃播放页</strong><br><br><a href="docs/images/player-flow.png"><img src="docs/images/player-flow.png" alt="流彩玻璃播放页" width="100%"></a></td>
<td width="50%" valign="top"><strong>玻璃面板播放页</strong><br><br><a href="docs/images/player-panel.png"><img src="docs/images/player-panel.png" alt="玻璃面板播放页" width="100%"></a></td>
</tr>
</table>

## 功能

- 扫描本机音乐目录，读取歌曲标签、内嵌封面和歌词；支持常见的 FLAC、MP3、M4A、OGG、WAV、AAC、Opus、AIFF 等格式。实际播放能力还取决于浏览器支持的音频编码。
- 按歌曲、歌手、专辑搜索、筛选和排序；支持收藏、最近播放、播放队列和自建歌单。
- 沉浸式歌词、随专辑封面变化的色彩氛围、进度条流星效果，以及渐弱音量后暂停的睡眠定时。
- 两种歌词版式；可调整字体、字号、字重、氛围强度，并分别开关逐词放大和歌词进度条。歌词慢半拍时，可以按 0.1 秒步长提前或延后，范围为前后 5 秒。
- 普通展开播放页保留顶部操作按钮；点击沉浸或全屏按钮，成功进入浏览器全屏后隐藏顶部工具栏。按 Esc 退出全屏，操作按钮恢复，音乐继续播放。
- 流彩玻璃支持独立调节播放背景亮度与模糊程度，默认保持清晰背景；首页卡片采用柔和边缘。
- 提供移动端布局和浏览器媒体控制。手机后台播放仍受浏览器与系统省电策略影响；如果系统结束浏览器进程，网页无法保证继续播放。

## 从源码构建

需要 Python 3.13、Docker Engine 与 Docker Compose。在仓库根目录运行：

```sh
python scripts/package-docker.py
mkdir -p nightwave-install
tar -xzf release/Docker部署/nightwave-docker-deploy.tar.gz -C nightwave-install
cd nightwave-install/nightwave-docker
cp .env.example .env
```

先编辑 `.env`，将 `MUSIC_LIBRARY_PATH` 改为目标机器的音乐目录，`MUSIC_UID` / `MUSIC_GID` 改为可读取该目录的账号 ID；在 Linux 上可用 `id -u`、`id -g` 查看。只供本机使用时将 `NIGHTWAVE_BIND_IP` 设为 `127.0.0.1`。然后执行：

```sh
sh deploy.sh
```

构建需要下载基础镜像和 Python 依赖。网页端不需要 npm 构建。Windows 可在 WSL 中执行以上命令，或使用下面的便携包方式。

## 便携包快速开始

最简单的跨设备部署方式是使用对应架构的离线便携包。包内包含应用镜像和启动脚本，不需要在目标设备上构建镜像。目标设备需预先安装并启动 Docker Engine 和 Docker Compose 插件。

Linux x86_64 示例：

```sh
package="$HOME/Downloads/nightwave-portable-amd64.tar.gz"
install="$HOME/nightwave-portable-install"
music="$HOME/Music"

mkdir -p "$install"
tar -xzf "$package" -C "$install"
sh "$install/nightwave-portable/deploy.sh" \
  --music-path "$music" \
  --port 18990 \
  --bind-ip 127.0.0.1 \
  --uid "$(id -u)" \
  --gid "$(id -g)"
```

然后在这台设备上打开 `http://127.0.0.1:18990/`。若要让同一局域网里的手机访问，把 `--bind-ip` 改成 `0.0.0.0`，并在防火墙中只允许可信局域网访问，再用电脑的局域网 IP 打开网页。`0.0.0.0` 是监听地址，不是浏览器地址。

AMD64、ARM64、Windows、飞牛 NAS 更新以及 HTTPS 入口的完整说明见 [`docs/部署说明.md`](docs/部署说明.md)。

## 本地预览和测试

静态演示页不需要额外前端构建工具：

```sh
python scripts/dev-server.py
```

打开脚本输出的本地地址。它只提供静态演示页面，不连接真实曲库 API。

运行 Python 后端测试需要安装 `server/requirements.txt` 中固定版本的依赖：

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -r server/requirements.txt
python -m unittest discover -s server -p 'test_*.py' -v
```

前端逻辑回归测试执行 `node scripts/verify-source.cjs`；浏览器集成测试另外需要 Playwright。

## 数据的存储

扫描和播放以只读方式读取音乐。启用上传时，仅专门的上传子目录可写。曲库缓存、歌单及共享资料保存在独立 Docker 持久卷中；服务可同步收藏、最近播放、播放位置和部分听歌偏好，属于同一服务的共享资料，不是独立多用户账号系统。主题和外观调整等设备设置仍保存在当前浏览器。

歌单服务不可用或请求超时时，歌单会切换到当前浏览器保存，可以继续新建、打开和编辑；页面会提示保存位置。浏览器保存的歌单不跨设备同步。这项回退不会修复曲库服务本身的连接故障。

## 许可

项目代码采用 [MIT 许可证](LICENSE)。字体、演示音频和封面资源的来源及许可范围见 [第三方与资源说明](THIRD_PARTY_NOTICES.md)。
