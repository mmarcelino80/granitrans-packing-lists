@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul

if not defined LOCALAPPDATA goto missing_installation
set "PREVIEW_ROOT=%LOCALAPPDATA%\GranitransV02Teste"
set "PREVIEW_PYTHON=%PREVIEW_ROOT%\venv\Scripts\python.exe"

if not exist "%PREVIEW_PYTHON%" goto missing_installation
if not exist "%~dp0private_preview_revision.py" goto missing_files
if not exist "%~dp0private-preview-requirements.txt" goto missing_files

"%PREVIEW_PYTHON%" -B "%~dp0private_preview_revision.py" --update-checkout "%PREVIEW_ROOT%"
if errorlevel 1 goto update_failed

echo.
echo Atualização concluída. Abra "Abrir Granitrans Teste.cmd" nesta pasta.
pause
exit /b 0

:missing_installation
echo Não foi encontrado o ambiente Python da instalação privada. Execute primeiro "Instalar Granitrans Teste.cmd".
pause
exit /b 1

:missing_files
echo Extraia o ZIP e mantenha todos os ficheiros da pasta tools juntos.
pause
exit /b 1

:update_failed
echo A atualização não foi concluída. A instalação anterior continua disponível.
pause
exit /b 1
