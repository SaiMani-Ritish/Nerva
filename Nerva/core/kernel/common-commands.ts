/**
 * Common shell commands: suggestions when the user types "$", and a reference
 * for the model. Uppercase words are for the user to fill in.
 *
 * Checked against the Ubuntu, Red Hat and MDN guides:
 *   https://ubuntu.com/server/docs/reference/cli-cheatsheet/
 *   https://www.redhat.com/en/blog/20-essential-linux-commands-every-user
 *   https://developer.mozilla.org/en-US/docs/Learn_web_development/Getting_started/Environment_setup/Command_line
 */
export const COMMON_COMMANDS: { usage: string; description: string }[] = [
  { usage: "ls -la", description: "List files, with hidden ones, sizes and dates" },
  { usage: "cd FOLDER", description: "Go to a folder (cd .. up, cd - back)" },
  { usage: "pwd", description: "Show the current folder" },
  { usage: "cat FILE", description: "Print a file" },
  { usage: "less FILE", description: "Page through a file (q quits)" },
  { usage: "head -n 20 FILE", description: "First 20 lines" },
  { usage: "tail -n 20 FILE", description: "Last 20 lines" },
  { usage: "vim FILE", description: "Edit a file (:wq saves and quits, :q! just quits)" },
  { usage: "grep -rn TEXT .", description: "Find text inside files" },
  { usage: "find . -name PATTERN", description: "Find files by name, e.g. '*.md'" },
  { usage: "wc -l FILE", description: "Count lines" },
  { usage: "file FILE", description: "Tell what type a file is" },
  { usage: "which COMMAND", description: "Show where a program is" },
  { usage: "mkdir FOLDER", description: "Create a folder" },
  { usage: "touch FILE", description: "Create an empty file" },
  { usage: "cp FILE COPY", description: "Copy a file (-a for a folder)" },
  { usage: "mv OLD NEW", description: "Move or rename" },
  { usage: "rm FILE", description: "Delete for good (-r for a folder)" },
  { usage: "chmod +x FILE", description: "Make a script executable" },
  { usage: "env", description: "List environment variables" },
  { usage: "curl -L URL", description: "Fetch a web address" },
  { usage: "tar -czf NAME.tar.gz FOLDER", description: "Pack a folder" },
  { usage: "tar -xf ARCHIVE", description: "Unpack an archive" },
];
