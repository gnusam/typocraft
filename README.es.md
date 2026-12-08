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
- Una carpeta de archivos Markdown sirve de biblioteca de notas, con etiquetas y favoritos.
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
| `F8` | Modo concentración |

## Instalación en Linux

Typocraft se compila desde el código fuente. La compilación se ejecuta en Docker, así que no necesita ni Node.js ni Rust en su máquina.

Necesita:

- Docker con Compose y Buildx, ejecutado por un usuario con UID 1000.
- Para la ejecución: `webkit2gtk-4.1`, `gtk3`, `libsoup3`, `glib2`, `cairo`, `gdk-pixbuf2`, `dbus`, `wayland` (nombres de los paquetes de Arch).
- Para los diálogos de archivos: `xdg-desktop-portal` con un backend como GTK o KDE.
- Para el script de instalación: `xdg-utils`.
- `~/.local/bin` en su `PATH`.

```bash
git clone https://github.com/gnusam/typocraft.git
cd typocraft
docker buildx bake --allow=network.host dev   # imagen de build, una sola vez
scripts/install-linux.sh                      # build release, instalado en ~/.local
```

Después abra archivos, o una carpeta para usarla como biblioteca de notas:

```bash
typocraft notes.md todo.md
typocraft ~/notes
```

El instalador añade Typocraft a «Abrir con» para los archivos Markdown y no cambia su aplicación predeterminada. Los logs van a `~/.cache/typocraft/typocraft.log`; defina `TYPOCRAFT_FOREGROUND=1` para mantener la aplicación vinculada a la terminal.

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
