//! The INI files most of these clients write: `[section]` lines, then
//! `key=value` lines. Comments start with `;` or `#`. A line that is neither is
//! passed over by the caller's rules, never an error.

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    pub(crate) key: String,
    pub(crate) value: String,
    pub(crate) line: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Section {
    /// Empty for the lines above the first section.
    pub(crate) name: String,
    pub(crate) line: usize,
    pub(crate) entries: Vec<Entry>,
    /// Lines that are not `key=value`, by number.
    pub(crate) unreadable: Vec<usize>,
}

impl Section {
    /// The first value of `key`, whatever its case.
    pub(crate) fn get(&self, key: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|entry| entry.key.eq_ignore_ascii_case(key))
            .map(|entry| entry.value.as_str())
    }
}

pub(crate) fn parse(text: &str) -> Vec<Section> {
    let mut sections = vec![Section::default()];
    for (index, raw) in text.lines().enumerate() {
        let line = index + 1;
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with(';') || trimmed.starts_with('#') {
            continue;
        }
        if let Some(name) = trimmed
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'))
        {
            sections.push(Section {
                name: name.to_string(),
                line,
                ..Section::default()
            });
            continue;
        }
        let Some(section) = sections.last_mut() else {
            continue;
        };
        match trimmed.split_once('=') {
            Some((key, value)) => section.entries.push(Entry {
                key: key.trim().to_string(),
                value: value.trim().to_string(),
                line,
            }),
            None => section.unreadable.push(line),
        }
    }
    sections
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sections_keys_and_unreadable_lines() {
        let sections = parse("top=1\n; note\n[a b]\nK = v=w\nnot a pair\n\n[c]\n");
        assert_eq!(sections.len(), 3);
        assert_eq!(sections[0].get("TOP"), Some("1"));
        assert_eq!(sections[1].name, "a b");
        assert_eq!(sections[1].get("k"), Some("v=w"));
        assert_eq!(sections[1].entries[0].line, 4);
        assert_eq!(sections[1].unreadable, vec![5]);
        assert!(sections[2].entries.is_empty());
    }
}
