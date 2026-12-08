#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(unix)]
    {
        if md_editor::app::launch::detach_if_needed() {
            return;
        }
    }
    md_editor::run()
}
