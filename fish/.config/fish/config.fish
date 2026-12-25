set fish_greeting # suppress welcome text

# bun
set -gx BUN_INSTALL "$HOME/.bun"
set -gx PATH $BUN_INSTALL/bin $PATH

function fish_right_prompt_loading_indicator -a last_prompt
    echo -n "$last_prompt" | sed -r 's/\x1B\[[0-9;]*[JKmsu]//g' | read -zl uncolored_last_prompt
    echo -n (set_color brblack)"$uncolored_last_prompt"(set_color normal)
end

if not set -q VSCODE_INJECTION; and test "$TERM_PROGRAM" != vscode; and test "$__CFBundleIdentifier" != com.t3tools.t3code
    if status is-interactive; and not set -q TMUX
        tmux attach -t default || tmux new -s default
    end
end
if command -v starship >/dev/null
    starship init fish | source
end
if command -v zoxide >/dev/null
    zoxide init fish | source
end
if command -v fnm >/dev/null
    fnm env --use-on-cd --shell fish --log-level quiet | source
end

fish_config theme choose custom


# Added by Antigravity CLI installer
set -gx PATH "/Users/mikededo/.local/bin" $PATH
