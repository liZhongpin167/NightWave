# 第三方与资源说明

根目录 `LICENSE` 的 MIT 授权适用于 NightWave 项目代码和文档。第三方字体及权利尚未核实的素材不因该文件自动获得 MIT 授权。

## Ubuntu 字体

`dist/assets/fonts/` 内附 Ubuntu 字体，按同目录 `UFL.txt` 中的 Ubuntu Font Licence 分发。来源说明见 `README.txt`。字体许可须随字体保留。

## 演示音频

`dist/assets/night.wav`、`tides.wav`、`echoes.wav` 对应 `scripts/prepare-assets.py` 中的程序合成演示音轨，不是用户曲库中的商业歌曲。该脚本需要 NumPy 和 Pillow；重新处理封面时需通过 `--covers` 指定素材目录。

## 演示封面

`dist/assets/night.jpg`、`tides.jpg`、`echoes.jpg` 是仓库已有演示图片。现有源码只记录了图片处理过程，没有随附可独立核验的原始图片授权证明。正式公开分发前，维护者须确认其来源与发布权限，或换成许可明确的图片；作者本人本次整理不会替这些素材声明 MIT 授权。

## 运行依赖

Python 运行依赖列于 `server/requirements.txt` 和 `server/requirements-remote.txt`；它们由各自项目的许可证约束，不属于 NightWave 自有代码。源码包不附带 Python wheel、Docker 基础镜像或已安装的依赖。离线二进制包需要另外核对并附带其分发所需的许可证文件。

用户接入的音乐、专辑封面和歌词不随源码发布，权利归各自权利人所有。

## 项目截图

`docs/images/` 中的四张截图由维护者提供，用于说明应用界面。截图中的歌曲封面、曲名和歌词属于相应权利人，与该仓库作者无关；项目 MIT 许可证不重新授权这些第三方内容。源码包不包含截图所示的商业音频文件。
