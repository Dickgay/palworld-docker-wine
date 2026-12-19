# 三人服 NAS 部署

适用于 x86-64 Linux、Docker Engine 和 Compose v2。两个镜像均由本仓库的 [GitHub Actions](https://github.com/Dickgay/palworld-docker-wine/actions/workflows/publish.yml) 构建。首次启动通过 SteamCMD 下载游戏，请留足磁盘空间。管理面板沿用上游界面。

1. 在 NAS 的独立目录中保存 [docker-compose.yml](docker-compose.yml)，保持文件名不变，使用默认项目名 `palworld-wine`。
2. 将三个 `REPLACE_...` 分别改为独立的随机游戏密码、游戏管理员密码和面板密码，建议使用至少 20 位随机字母和数字。面板直接读写这个文件，请限制文件权限，勿上传编辑后的文件。
3. 面板默认只允许 NAS 本机访问。要在可信内网访问，可将 `127.0.0.1:8220:8220` 中的地址改为 NAS 内网地址，防火墙只允许管理设备访问。面板拥有 Docker 套接字权限，建议配合 HTTPS 或 SSH 隧道，严禁向公网转发面板和 REST 接口。
4. 在该目录运行以下命令。

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose logs -f palworld-wine
```

游戏连接端口为 UDP 8211。面板地址为 `http://127.0.0.1:8220` 或上述内网地址的 8220 端口，用户名可填 admin，密码使用 MANAGER_PASSWORD。首次启动会创建新世界，不会自动导入其他机器的存档。

游戏数据位于 `palworld_data` 命名卷。游戏内置的备份功能沿用上游的 Wine 设置，默认关闭。请在导入存档、安装 MOD 和更新前独立备份游戏卷和配置文件。请勿执行 `docker compose down -v`，它会删除存档卷。

要锁定版本，可将模板中的三个 `:latest` 同时换成同一成功发布记录中的 `:sha-完整提交哈希`。
