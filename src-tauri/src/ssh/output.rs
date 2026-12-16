//! Where a session's output goes, and the events it reports.

use super::*;

/// Where a session's output goes: a channel made by the window showing it.
/// A tab moved to another window swaps the channel ([`SessionOutput::attach`]),
/// and the session stays connected.
#[derive(Clone)]
pub struct SessionOutput(pub(super) Arc<std::sync::Mutex<OutputTarget>>);

pub(super) struct OutputTarget {
    pub(super) channel: Channel<InvokeResponseBody>,
    pub(super) window: String,
}

impl SessionOutput {
    pub fn new(channel: Channel<InvokeResponseBody>, window: impl Into<String>) -> Self {
        Self(Arc::new(std::sync::Mutex::new(OutputTarget {
            channel,
            window: window.into(),
        })))
    }

    pub(super) fn target(&self) -> std::sync::MutexGuard<'_, OutputTarget> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn send(&self, body: InvokeResponseBody) {
        let _ = self.target().channel.send(body);
    }

    /// The label of the window the output goes to.
    pub fn window(&self) -> String {
        self.target().window.clone()
    }

    /// Send what follows to `channel`, in `window`. The old channel's last
    /// message is `moved`: everything before it is the old window's to pass on.
    pub fn attach(&self, channel: Channel<InvokeResponseBody>, window: impl Into<String>) {
        let mut target = self.target();
        if let Ok(json) = serde_json::to_string(&OutputEvent::Moved) {
            let _ = target.channel.send(InvokeResponseBody::Json(json));
        }
        target.channel = channel;
        target.window = window.into();
    }
}

/// Everything a worker needs to talk back to the app.
#[derive(Clone)]
pub struct SessionContext {
    pub app: AppHandle,
    pub connection_id: String,
    pub session_id: String,
    /// Raw terminal output. Created by the frontend before `ssh_connect`.
    pub output: SessionOutput,
    /// `SshState::page` of the output's window when the connect began: a
    /// reload since then means nobody is left to use the session.
    pub page: u64,
}

/// Control messages travel on the same channel as the bytes, as JSON, so
/// they are delivered in order with the output and buffered by the
/// frontend sink if the terminal has not mounted yet (a shell that exits
/// immediately is still reported).
#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OutputEvent {
    /// The session failed. Flattened: `{"kind":"error","code":…,"message":…}`.
    Error(crate::error::CommandError),
    /// The session is over. `exit_status` is what its shell exited with, when it
    /// exited by itself and the server said so: `None` for a shell that a signal
    /// killed, a session the user closed, or a server that hung up first.
    Closed { exit_status: Option<i32> },
    /// The connection is lost: attempt `attempt` of `max_attempts` starts in
    /// `delay_ms`. `message` says what went wrong last.
    Reconnecting {
        attempt: u8,
        max_attempts: u8,
        delay_ms: u64,
        message: String,
    },
    /// A new shell took over; the session id stays the same.
    Reconnected,
    /// The connection is lost and nothing more happens until the user asks
    /// (`ssh_reconnect`) or closes the pane.
    ReconnectStopped(crate::error::CommandError),
    /// The session's output goes to another window from here on.
    Moved,
}

impl SessionContext {
    pub(super) fn send_output(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.output.send(InvokeResponseBody::Raw(bytes.to_vec()));
    }

    pub(super) fn send_event(&self, event: OutputEvent) {
        if let Ok(json) = serde_json::to_string(&event) {
            self.output.send(InvokeResponseBody::Json(json));
        }
    }

    pub(crate) fn log(&self, level: &str, source: &str, message: String) {
        crate::logs::log(&self.app, level, source, message);
    }

    pub(crate) fn emit_error(&self, message: String) {
        self.send_event(OutputEvent::Error(message.into()));
    }

    /// Put the session in the registry before its worker starts, so a
    /// worker that exits at once still finds (and removes) its own entry.
    pub(crate) fn register(&self, handle: SessionHandle) -> Result<(), String> {
        let state = self
            .app
            .try_state::<SshState>()
            .ok_or_else(|| "SSH state is not managed".to_string())?;
        let window = self.output.window();
        state.register(
            self.session_id.clone(),
            handle.with_output(self.output.clone(), &self.connection_id),
            &window,
            self.page,
        )
    }

    /// Drop the session from the registry and tell the frontend it is gone.
    pub(crate) fn finish(&self, exit_status: Option<i32>) {
        if let Some(state) = self.app.try_state::<SshState>() {
            state.sessions.remove(&self.session_id);
        }
        self.send_event(OutputEvent::Closed { exit_status });
    }
}
