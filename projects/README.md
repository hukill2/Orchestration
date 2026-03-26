# Projects Directory

All project-specific state, data artifacts, and configuration files must live under this folder. The orchestrator core and UI should only read from here, never write code or logic inside.

Each project should have its own subdirectory; a recommended minimal structure is:

`
/projects
  /<project-slug>
    /manifest.json
    /artifacts
    /scripts
`

Add README.md entries per project as needed.
