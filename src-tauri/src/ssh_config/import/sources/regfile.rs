//! A `.reg` export of registry keys, as regedit writes it (`reg export`):
//! `Windows Registry Editor Version 5.00` in UTF-16LE, or `REGEDIT4` in the
//! ANSI code page; then `[HKEY_…\path]` lines, each followed by its values,
//! `"Name"="text"` (with `\\` and `\"` escaped) or `"Name"=dword:0000001f`.
//! Other value types (`hex:`, `hex(2):`…) are not needed and are passed over.
//! Format: https://support.microsoft.com/en-us/topic/how-to-add-modify-or-delete-registry-subkeys-and-values-by-using-a-registration-entries-reg-file-9c7f37cf-a5e9-e1cd-c4fa-2a26218a1a23

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RegValue {
    Text(String),
    Dword(u32),
}

impl RegValue {
    pub(crate) fn text(&self) -> String {
        match self {
            RegValue::Text(text) => text.clone(),
            RegValue::Dword(number) => number.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RegKey {
    /// The whole path, `HKEY_CURRENT_USER\…` as written.
    pub(crate) path: String,
    /// The last part of the path, still escaped as the program wrote it.
    pub(crate) name: String,
    pub(crate) line: usize,
    pub(crate) values: Vec<(String, RegValue)>,
}

/// A quoted string at the start of `text`: its contents, unescaped, and what
/// follows the closing quote. `None` if it does not close.
fn quoted(text: &str) -> Option<(String, &str)> {
    let rest = text.strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = rest.char_indices();
    while let Some((index, c)) = chars.next() {
        match c {
            '\\' => out.push(chars.next()?.1),
            '"' => return Some((out, &rest[index + 1..])),
            c => out.push(c),
        }
    }
    None
}

/// Every key of the export with its readable values, in the file's order.
/// Returns also the lines that could not be read.
pub(crate) fn parse(text: &str) -> (Vec<RegKey>, Vec<usize>) {
    let mut keys: Vec<RegKey> = Vec::new();
    let mut unreadable = Vec::new();
    let mut continued = false;
    for (index, raw) in text.lines().enumerate() {
        let line = index + 1;
        let trimmed = raw.trim();
        // A long `hex:` value goes on over lines ending in `\`.
        let was_continued = continued;
        continued = trimmed.ends_with('\\');
        if was_continued
            || trimmed.is_empty()
            || trimmed.starts_with(';')
            || trimmed == "REGEDIT4"
            || trimmed.starts_with("Windows Registry Editor")
        {
            continue;
        }
        if let Some(path) = trimmed
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'))
        {
            let name = path.rsplit('\\').next().unwrap_or_default().to_string();
            keys.push(RegKey {
                path: path.to_string(),
                name,
                line,
                values: Vec::new(),
            });
            continue;
        }
        let Some(key) = keys.last_mut() else {
            unreadable.push(line);
            continue;
        };
        let Some((name, rest)) = quoted(trimmed) else {
            // `@=` is the key's default value, which no client uses.
            if !trimmed.starts_with('@') {
                unreadable.push(line);
            }
            continue;
        };
        let Some(data) = rest.trim_start().strip_prefix('=') else {
            unreadable.push(line);
            continue;
        };
        let data = data.trim();
        let value = if let Some((text, _)) = quoted(data) {
            RegValue::Text(text)
        } else if let Some(hex) = data.strip_prefix("dword:") {
            match u32::from_str_radix(hex.trim(), 16) {
                Ok(number) => RegValue::Dword(number),
                Err(_) => {
                    unreadable.push(line);
                    continue;
                }
            }
        } else {
            // `hex:`, `hex(2):`… and `-` (a deletion): nothing SSIX reads.
            continue;
        };
        key.values.push((name, value));
    }
    (keys, unreadable)
}

/// The keys right under `parent` (a path ending such as
/// `\SimonTatham\PuTTY\Sessions`), whatever the hive is called.
pub(crate) fn children_of(keys: Vec<RegKey>, parent: &str) -> Vec<RegKey> {
    let parent = parent.to_ascii_lowercase();
    keys.into_iter()
        .filter(|key| {
            let lower = key.path.to_ascii_lowercase();
            lower
                .rsplit_once('\\')
                .is_some_and(|(above, _)| above.ends_with(&parent))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_strings_and_dwords_are_read_and_the_rest_passed_over() {
        let text = "Windows Registry Editor Version 5.00\r\n\r\n\
            [HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\My%20Server]\r\n\
            \"HostName\"=\"a\\\\b \\\"q\\\"\"\r\n\
            \"PortNumber\"=dword:00000016\r\n\
            \"Blob\"=hex:01,02,\\\r\n  03,04\r\n\
            @=\"x\"\r\n\
            \"Broken\r\n\
            \"Bad\"=dword:zz\r\n";
        let (keys, unreadable) = parse(text);
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].name, "My%20Server");
        let value = |name: &str| {
            keys[0]
                .values
                .iter()
                .find(|(n, _)| n == name)
                .map(|(_, v)| v.clone())
        };
        assert_eq!(value("HostName"), Some(RegValue::Text("a\\b \"q\"".into())));
        assert_eq!(value("PortNumber"), Some(RegValue::Dword(22)));
        assert_eq!(unreadable, vec![9, 10]);
        let under = children_of(keys, r"\SimonTatham\PuTTY\Sessions");
        assert_eq!(under.len(), 1);
    }
}
