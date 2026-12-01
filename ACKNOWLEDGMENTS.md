# Acknowledgments

## Where the ideas came from

Several tools in GlobalBoost Studio grew out of ideas explored in open source projects by
[Philipp Emanuel Weidmann](https://github.com/p-e-w). We are grateful for that work and
recommend it to anyone interested in running their own models.

| Studio tool | Idea it builds on | Project |
| --- | --- | --- |
| Write | Offering two versions of the next paragraph and choosing with the arrow keys | [Arrows](https://github.com/p-e-w/arrows) |
| Compare | Judging chatbots by blind votes instead of impressions | [Chatbot Clinic](https://github.com/p-e-w/chatbot_clinic) |
| Triggers | Having a model place markers in its reply that set off prepared actions | [Sorcery](https://github.com/p-e-w/sorcery) |
| Maps | Asking a model one yes or no question per country and drawing the answers on a world map | llm-beliefs |
| Word-by-word confidence | Looking inside a model's choices rather than only at its text | [Lophius](https://github.com/p-e-w/lophius) |

[Waidrin](https://github.com/p-e-w/waidrin), by the same author, is a role-playing engine
built on structured output. A story tool along those lines is on the list of welcome ideas
in [CONTRIBUTING.md](CONTRIBUTING.md).

**GlobalBoost Studio is an independent implementation.** It was written from the public
descriptions of those ideas and contains no source code, prompts, text or assets from the
projects above. Those projects are licensed under the GNU Affero General Public License;
this one is licensed under MIT. Ideas and methods are free for anyone to build on, and the
credit here is given gladly, not because a license requires it.

## Data

The world map outlines in `src/data/world-map.js` are derived from
[Natural Earth](https://www.naturalearthdata.com) 1:110m data, which is in the public domain,
as packaged by [world-atlas](https://github.com/topojson/world-atlas) (ISC license).

## Tools used to build, not shipped in the app

| Tool | Used for | License |
| --- | --- | --- |
| [esbuild](https://esbuild.github.io) | packing the single-file version | MIT |
| [d3-geo](https://github.com/d3/d3-geo) | projecting the map | ISC |
| [topojson-client](https://github.com/topojson/topojson-client) | reading the map data | ISC |
| [i18n-iso-countries](https://github.com/michaelwittig/node-i18n-iso-countries) | country codes | MIT |

The app itself has no runtime dependencies.
