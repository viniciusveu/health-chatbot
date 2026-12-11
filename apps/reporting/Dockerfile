# The reporting service. Build context: apps/reporting
#   docker build -t health-chatbot-reporting apps/reporting

# 1. Build with the full SDK image...
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# Restore from the project files alone, so this layer stays cached until a
# package changes. --locked-mode refuses anything packages.lock.json lacks.
COPY global.json Directory.Build.props Directory.Packages.props .editorconfig ./
COPY src/Reporting.Api/Reporting.Api.csproj src/Reporting.Api/packages.lock.json src/Reporting.Api/
RUN dotnet restore src/Reporting.Api/Reporting.Api.csproj --locked-mode

COPY src/ src/
RUN dotnet publish src/Reporting.Api/Reporting.Api.csproj --configuration Release --no-restore --output /app

# 2. ...and run on the chiseled ASP.NET image: no shell and no package
# manager, a non-root user by default, and a fraction of the size.
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled
WORKDIR /app
COPY --from=build /app .
EXPOSE 8080
ENTRYPOINT ["dotnet", "Reporting.Api.dll"]
