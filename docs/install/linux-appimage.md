# Linux: AppImage

AppImage позволяет запускать приложение без установки системного пакета. Скачай файл для своей архитектуры из **Assets** [последнего релиза](https://github.com/kurerid/chasing-plans/releases/latest). Для Debian / Ubuntu также доступна [установка DEB](linux-deb.md), для Fedora — [RPM](linux-rpm.md).

## Запустить и добавить в меню

Скачай `.AppImage`. В терминале укажи путь к скачанному файлу вместо примера:

```bash
mkdir -p "$HOME/Applications"
cp '/путь/к/скачанному-файлу.AppImage' "$HOME/Applications/chasing-plans.AppImage"
chmod +x "$HOME/Applications/chasing-plans.AppImage"
"$HOME/Applications/chasing-plans.AppImage"
```

Чтобы запускать приложение из меню, создай ярлык следующей командой:

```bash
mkdir -p "$HOME/.local/share/applications"
cat > "$HOME/.local/share/applications/chasing-plans.desktop" <<EOF_DESKTOP
[Desktop Entry]
Type=Application
Name=Chasing Plans
Comment=Прогресс планов Codex-агентов
Exec="$HOME/Applications/chasing-plans.AppImage"
Icon=utilities-system-monitor
Terminal=false
Categories=Development;ProjectManagement;
EOF_DESKTOP
```

Найди **Chasing Plans** в меню приложений. Если меню не обновилось сразу, выйди из сеанса и войди снова. Ярлык использует системную иконку; для обновления приложения замени AppImage по тому же пути и снова выдай право на запуск.

Если запуск сообщает об отсутствии FUSE, смотри [инструкцию AppImage](https://docs.appimage.org/user-guide/troubleshooting/fuse.html) для своего дистрибутива.

Для удаления закрой приложение, удали `~/Applications/chasing-plans.AppImage` и `~/.local/share/applications/chasing-plans.desktop`.

## Подключить планы

При первом запуске выбери папку с планами в настройках. Дальнейшие шаги — в разделе [«Подключить планы»](../../README.md#подключить-планы).

[← Вернуться к выбору сборки](../../README.md#установить-приложение)
