# Projects app

One short line per job, from first enquiry to handover, with agents' reviews for the director to read.
It is the same build as the other apps, run with `APP_MODE=projects` (projects.rexperts.co.uk), and
opens from its tile on the hub.

- **Monday stays the master record** for stage, value and dates. The app reads the Commercial
  Enquiries, Residential Enquiries and Live Projects boards when its copy is over five minutes old, or
  when someone presses *Update from Monday*. It never writes to Monday.
- A live project and the enquiry in its *Sales Lead* column are shown as one job.
- **Reviews** come from Claude's `enquiry-reviewer` agent through the app's MCP address (`/mcp`):
  `find_projects`, `get_project`, `save_enquiry_review`. An enquiry that isn't on Monday is listed as
  "Not on Monday" until someone links it on its page.
- Everyone given access can read every project and review. Access is set on the hub's Team page.

## Setting up the site

| Variable | Value |
| --- | --- |
| `APP_MODE` | `projects` |
| `PRICE_DATA_DIR` | a private folder of its own that survives redeploys |
| `SESSION_SECRET`, `SETUP_CODE` | new random values |
| `SSO_SECRET` | the same as the hub's |
| `HUB_URL` | the hub's address |
| `PUBLIC_URL` | this site's address |
| `MONDAY_API_TOKEN` | a Monday personal API token that can see the three boards |

The hub needs this version too, for the tile. `HUB_PROJECTS_URL` changes the address the tile opens.
Then on the hub's Team page give people access, and in Claude add a custom connector named
**Rexperts Projects** with `https://<site>/mcp` (the agent's tool names depend on that name).

Not built yet: approving or declining a reply, adding an enquiry to Monday, instructions to agents.
