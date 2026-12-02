; Своя проверка «Quazar ещё запущен?» для установщика и деинсталлятора (electron-builder подхватывает
; build/installer.nsh сам).
;
; Стандартная проверка electron-builder запускает PowerShell (Get-CimInstance) до восьми раз за обновление:
; с антивирусом каждый запуск занимает секунды, и всё это время окна нет. А если старая копия не закрылась
; за пару попыток, тихий установщик просто выходит — без установки и без перезапуска приложения.
;
; Здесь: tasklist/taskkill (доли секунды), процессы только текущего пользователя, при обновлении — ждём, пока
; приложение закроется само (оно выходит сразу после запуска установщика), затем закрываем принудительно и
; не сдаёмся молча.
!macro customCheckAppRunning
  StrCpy $R1 0
  quazar_check:
    nsExec::Exec `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
    Pop $R0
    StrCmp $R0 0 0 quazar_not_running

    ${if} $R1 == 0
    ${andIfNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK quazar_confirmed
      Quit
      quazar_confirmed:
      StrCpy $R1 20
    ${endIf}

    IntOp $R1 $R1 + 1
    ; Обновление: несколько секунд даём приложению закрыться самому — так профиль (ключи, сессия) сохраняется
    ; штатно. Обычно оно уже закрыто к первой проверке.
    ${if} ${isUpdated}
    ${andIf} $R1 < 20
      Sleep 250
      Goto quazar_check
    ${endIf}

    DetailPrint "$(appClosing)"
    nsExec::Exec `"$CmdPath" /C taskkill /F /T /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%"`
    Pop $R0
    Sleep 500

    ; Десять попыток без результата: спрашиваем пользователя (в тихом режиме — отмена, как и раньше).
    ${if} $R1 > 30
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY quazar_retry
      Quit
      quazar_retry:
      StrCpy $R1 20
    ${endIf}
    Goto quazar_check

  quazar_not_running:
!macroend
