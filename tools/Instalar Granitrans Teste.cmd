@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul

if not defined LOCALAPPDATA goto no_local_directory
set "PREVIEW_ROOT=%LOCALAPPDATA%\GranitransV02Teste"
set "PREVIEW_VENV=%PREVIEW_ROOT%\venv"
set "PREVIEW_PYTHON=%PREVIEW_VENV%\Scripts\python.exe"

if not exist "%~dp0private_preview.py" goto missing_files
if not exist "%~dp0private_preview_revision.py" goto missing_files
if not exist "%~dp0private-preview-requirements.txt" goto missing_files
git.exe --version >nul 2>&1
if errorlevel 1 goto no_git
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" goto find_python
if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" goto find_python
if exist "%LOCALAPPDATA%\Microsoft\Edge\Application\msedge.exe" goto find_python
goto no_edge

:find_python
py.exe -3 -c "import struct, sys; raise SystemExit(sys.version_info < (3, 10) or struct.calcsize('P') != 8)" >nul 2>&1
if not errorlevel 1 (
  set "PREVIEW_BOOTSTRAP=py.exe -3"
  goto prepare_checkout
)
python.exe -c "import struct, sys; raise SystemExit(sys.version_info < (3, 10) or struct.calcsize('P') != 8)" >nul 2>&1
if errorlevel 1 goto no_python
set "PREVIEW_BOOTSTRAP=python.exe"

:prepare_checkout
%PREVIEW_BOOTSTRAP% -B "%~dp0private_preview_revision.py" --install-checkout "%PREVIEW_ROOT%"
if errorlevel 1 goto install_failed

:prepare_environment
if exist "%PREVIEW_PYTHON%" goto install_packages
echo A preparar o ambiente Python local...
%PREVIEW_BOOTSTRAP% -m venv "%PREVIEW_VENV%"
if errorlevel 1 goto install_failed

:install_packages
echo A instalar as dependências do teste privado...
"%PREVIEW_PYTHON%" -m pip --require-virtualenv --disable-pip-version-check install --no-input --only-binary=:all: -r "%~dp0private-preview-requirements.txt"
if errorlevel 1 goto install_failed
"%PREVIEW_PYTHON%" -c "from playwright.sync_api import sync_playwright"
if errorlevel 1 goto install_failed
echo.
echo Instalação concluída. Abra "Abrir Granitrans Teste.cmd" para iniciar o teste privado.
pause
exit /b 0

:no_local_directory
set "PREVIEW_ERROR=O Windows não disponibilizou a pasta de aplicações locais deste utilizador."
goto failure

:missing_files
set "PREVIEW_ERROR=Mantenha os ficheiros do teste privado juntos na mesma pasta e volte a executar a instalação."
goto failure

:no_git
set "PREVIEW_ERROR=Instale o Git para Windows e volte a executar a instalação."
goto failure

:no_edge
set "PREVIEW_ERROR=Instale o Microsoft Edge na localização padrão do Windows e volte a executar a instalação."
goto failure

:no_python
set "PREVIEW_ERROR=Instale o Python 64 bits, versão 3.10 ou mais recente, e volte a executar a instalação."
goto failure

:install_failed
set "PREVIEW_ERROR=A instalação não foi concluída. Consulte o erro acima e volte a executar este ficheiro."

:failure
echo.
echo %PREVIEW_ERROR%
pause
exit /b 1
