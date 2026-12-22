@echo off
setlocal
set "DIR=%~dp0"
if "%ATLAS_JAR%"=="" set "ATLAS_JAR=%DIR%..\atlas-cli\target\atlas.jar"
if not exist "%ATLAS_JAR%" (
  echo atlas.jar not found: %ATLAS_JAR% ^(run: mvn -DskipTests package^)
  exit /b 1
)
java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -jar "%ATLAS_JAR%" %*
