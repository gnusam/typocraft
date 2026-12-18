<div align="center">

# Typocraft

**Un editor de Markdown WYSIWYG que respeta su Markdown tal cual.**

Escriba sobre la página ya renderizada y conserve archivos `.md` simples. Construido con Tauri 2 y Rust.

[English](README.md) | [Français](README.fr.md) | Español

<img src="docs/screenshots/es.png" alt="Typocraft muestra la biblioteca de notas, el esquema y un documento renderizado con un diagrama, una tabla, un aviso, tareas y una fórmula">

</div>

## Funciones

### Escribir

- Edite directamente en el documento renderizado, o pase al modo código fuente.
- Guardar no cambia el formato de su Markdown, así que los diffs solo muestran lo que usted ha cambiado.
- Pestañas, esquema, buscar y reemplazar, paleta de comandos.
- Diseño mínimo o detallado, modo concentración, solo lectura, temas claro y oscuro.

### Renderizar

- Tablas, listas de tareas, notas al pie y avisos `> [!NOTE]` al estilo de GitHub.
- Diagramas Mermaid, fórmulas KaTeX, bloques de código con resaltado.
- En la página solo están los bloques cercanos a la zona visible, lo que mantiene ligeros los documentos largos.

### Proteger sus archivos

- Los cambios hechos por otros programas se recargan. Si tiene cambios sin guardar, usted elige qué versión prevalece.
- Historial local de versiones y papelera dentro de la aplicación.
- Una carpeta de archivos Markdown sirve de biblioteca de notas, con un árbol de subcarpetas desplegable, un filtro difuso por nombre de archivo, etiquetas y favoritos.
- Las imágenes pegadas se guardan en una carpeta `<nombre>.assets` junto al documento.
- Sincronización opcional con un almacenamiento compatible con S3. Un conflicto genera una copia aparte, nunca una sobrescritura silenciosa.
- Exportación a HTML o PNG.

### Atajos

| Teclas | Acción |
| --- | --- |
| `Ctrl+K` | Paleta de comandos |
| `Ctrl+E` | Modo código fuente |
| `Ctrl+Shift+M` | Diseño mínimo o detallado |
| `Ctrl+Shift+O` | Esquema |
| `Ctrl+B` | Negrita |
| `Ctrl+I` | Cursiva |
| `Ctrl+Shift+X` | Tachado |
| `` Ctrl+Shift+` `` | Código en línea |
| `Ctrl+Shift+K` | Enlace |
| `F8` | Modo concentración |

## Instalación

Typocraft está disponible para Linux y Windows, ambos en x86_64. Cada release se publica en [GitHub Releases](https://github.com/gnusam/typocraft/releases) con binarios firmados.

### Linux, desde una release

Este método instala en `~/.local` el binario firmado de la última release, sin compilar nada.

Necesita:

- Para la ejecución: `webkit2gtk-4.1`, `gtk3`, `libsoup3`, `glib2`, `cairo`, `gdk-pixbuf2`, `dbus`, `wayland` (nombres de los paquetes de Arch).
- Para los diálogos de archivos: `xdg-desktop-portal` con un backend como GTK o KDE.
- Para el script de instalación: `xdg-utils`, `curl` y `minisign` (`sudo pacman -S minisign` o `sudo apt install minisign`), que comprueba la firma antes de instalar nada.
- `~/.local/bin` en su `PATH`.

```bash
git clone https://github.com/gnusam/typocraft.git
cd typocraft
scripts/install-linux.sh --release            # última release
scripts/install-linux.sh --release v0.3.0     # o una versión concreta
```

Después abra archivos, o una carpeta para usarla como biblioteca de notas:

```bash
typocraft notes.md todo.md
typocraft ~/notes
```

El instalador añade Typocraft a «Abrir con» para los archivos Markdown y no cambia su aplicación predeterminada. Los logs van a `~/.cache/typocraft/typocraft.log`; defina `TYPOCRAFT_FOREGROUND=1` para mantener la aplicación vinculada a la terminal.

### Linux, desde el código fuente

La compilación se ejecuta en Docker, así que no necesita ni Node.js ni Rust en su máquina. Los requisitos de ejecución son los mismos de arriba, más Docker con Compose y Buildx, ejecutado por un usuario con UID 1000.

```bash
git clone https://github.com/gnusam/typocraft.git
cd typocraft
docker buildx bake --allow=network.host dev   # imagen de build, una sola vez
scripts/install-linux.sh                      # build release, instalado en ~/.local
```

### Windows

Descargue `typocraft-windows-x86_64-setup.exe` desde la [última release](https://github.com/gnusam/typocraft/releases/latest/download/typocraft-windows-x86_64-setup.exe) y ejecútelo. El instalador trabaja por usuario y no pide derechos de administrador.

El instalador no está firmado con un certificado Authenticode, así que SmartScreen avisa la primera vez. Haga clic en «Más información» y después en «Ejecutar de todas formas». Las actualizaciones se firman aparte y las verifica el propio Typocraft.

## Actualizaciones

Typocraft busca una nueva release 60 segundos después de arrancar y luego cada 6 horas. Una versión nueva se descarga en silencio, se verifica su firma y un pequeño aviso le indica que está lista. Se abre en el próximo inicio, de modo que un documento abierto nunca se interrumpe. En Windows, la actualización se instala al cerrar la aplicación.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#333333", "primaryTextColor": "#ffffff", "primaryBorderColor": "#F5A623", "lineColor": "#F5A623", "clusterBkg": "#FFF8EC", "clusterBorder": "#F5A623", "titleColor": "#333333", "background": "#ffffff", "textColor": "#333333", "secondaryColor": "#FFF8EC", "secondaryTextColor": "#333333", "tertiaryColor": "#ffffff", "tertiaryTextColor": "#333333", "edgeLabelBackground": "#ffffff", "labelBackground": "#ffffff", "fontFamily": "system-ui, sans-serif"}, "themeCSS": ".edgeLabel, .edgeLabel p, .edgeLabel span, .edgeLabel div { color: #333333 !important; background: #ffffff !important; } .edgeLabel rect, .edgeLabel foreignObject div { fill: #ffffff !important; background: #ffffff !important; }"}}%%
flowchart TB
    subgraph PU["Publicación"]
        TG["Tag<br/>vX.Y.Z"]:::main
        CI["La CI compila<br/>y firma"]:::worker
        RL["Release de<br/>GitHub"]:::lead
    end
    subgraph PC["Su máquina"]
        CK["Comprobación al inicio,<br/>luego cada 6 h"]:::main
        VF["Firma<br/>verificada"]:::worker
        RP["Binario<br/>reemplazado"]:::worker
        RS["Versión nueva en el<br/>próximo inicio"]:::lead
    end
    TG --> CI --> RL --> CK --> VF --> RP --> RS
    classDef worker fill:#333333,stroke:#F5A623,color:#ffffff,stroke-width:2px;
    classDef lead fill:#F5A623,stroke:#333333,color:#333333,stroke-width:2px;
    classDef main fill:#FFF8EC,stroke:#F5A623,color:#333333,stroke-width:1px;
```

- Los binarios están firmados y no se escribe nada en disco antes de que la firma sea válida. Una actualización fallida deja intacta la versión instalada y se reintenta en la siguiente comprobación.
- En Linux, solo se actualiza la copia `~/.local/bin/typocraft`. Una compilación de desarrollo, un binario ejecutado desde otro lugar o una copia iniciada con un perfil nunca se actualizan.
- Para desactivar las actualizaciones, use la categoría «Actualizaciones» de los ajustes. La misma página muestra la versión instalada y la versión que espera al próximo inicio, si la hay.
- Si una versión no arranca, reinstale una conocida con `scripts/install-linux.sh --release vX.Y.Z` (o `scripts/install-linux.sh` para compilar desde el código fuente). En Windows, vuelva a ejecutar el instalador de esa release.

## Desarrollo

Todo pasa por Compose, con la misma imagen de build.

```bash
docker compose up --exit-code-from test test    # tipos, build web, tests del front y de Rust
docker compose up --exit-code-from build build  # binario de debug
docker compose up --exit-code-from e2e e2e      # pulsaciones reales en una pantalla X virtual
```

## Arquitectura

La parte Rust es la dueña del documento: texto fuente, índice de bloques y pila de deshacer. La webview solo dibuja los bloques en pantalla y devuelve las modificaciones.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#333333", "primaryTextColor": "#ffffff", "primaryBorderColor": "#F5A623", "lineColor": "#F5A623", "clusterBkg": "#FFF8EC", "clusterBorder": "#F5A623", "titleColor": "#333333", "textColor": "#333333", "fontFamily": "system-ui, sans-serif"}}}%%
flowchart TB
    subgraph WEB["Webview, TypeScript"]
        direction TB
        V["Desplazamiento<br/>virtual"]:::box
        I["Entrada y<br/>cursor"]:::box
        P["Paneles, diagramas<br/>y fórmulas"]:::box
    end
    IPC["IPC de Tauri"]:::bridge
    subgraph CORE["Rust"]
        direction TB
        M["Modelo de documento<br/>y renderizado"]:::box
        S["Archivos, historial,<br/>papelera y notas"]:::box
        X["Exportación HTML<br/>y sincronización S3"]:::box
    end
    WEB <--> IPC
    IPC <--> CORE
    classDef box fill:#333333,stroke:#F5A623,color:#ffffff,stroke-width:2px;
    classDef bridge fill:#F5A623,stroke:#333333,color:#333333,stroke-width:2px;
```

## Estado del proyecto

La interfaz está disponible en español, inglés y francés. Sigue el idioma del sistema y usa el inglés para cualquier otro idioma; puede elegir uno en los ajustes, y el cambio se aplica la próxima vez que se inicie Typocraft. Linux es la única plataforma en la que este fork se usa y se ha probado. El código para macOS y Windows heredado del proyecto original sigue ahí, pero no se ha probado aquí. La exportación directa a PDF solo existe en el código de Windows y no funciona en Linux.

## Créditos y licencia

Typocraft es un fork de [MarkEditor](https://github.com/laoertongxue/MarkEditor). Licencia MIT, véase [LICENSE](LICENSE).
