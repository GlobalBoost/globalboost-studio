# Contributing

Thanks for wanting to improve GlobalBoost Studio. Bug reports, ideas and pull requests are
all welcome.

## Ground rules

These keep the project what it is. A change that breaks one of them needs a very good reason.

1. **Nothing leaves the device unasked.** The app contacts only the addresses listed under
   Connections and the addresses in a person's own triggers. No analytics, no fonts or
   scripts from the network, no update checks.
2. **No runtime dependencies.** The app is plain HTML, CSS and JavaScript modules. It must
   keep working when the folder is served by any static file server, with no build step.
3. **Model output is never trusted.** Put text on the page through `h()` in `src/ui/dom.js`
   or `markdown()` in `src/ui/shared.js`. Do not use `innerHTML` with anything a model, a
   file or a server produced.
4. **Say it plainly.** Interface text is for people who do not write code. Name things by
   what they do, keep sentences short, and make error messages say what went wrong and
   what to try.
5. **Be honest about the demo model.** Anything it produces must stay clearly marked as
   simulated.

## Getting set up

```sh
npm install
npm test
node server.mjs
```

`npm run demo` starts a pretend model server on port 8799. Add `http://localhost:8799/v1`
under Connections to exercise real network requests without a model. Pass `--no-cors` to
practice the relay, or `--no-completions` to practice the chat fallback in Write.

## Making a change

- Logic belongs in `src/core/`, where it can be tested without a browser. Screens in
  `src/ui/` should stay thin.
- Add or update tests in `test/` for anything in `src/core/`, `server.mjs` or `scripts/`.
- Run `npm test` before you open a pull request. Run `npm run bundle` if you changed
  anything under `src/`, so the single-file version stays current.
- Keep the version number the same in `package.json` and `src/core/version.js`. A test
  checks this.
- Describe what the change does for the person using the studio, not only what the code
  does.

## Ideas that would be welcome

- A story tool with structured output that keeps track of characters and places
- Image input in Chat for models that accept it
- A higher-detail map that includes small states
- Survey answers in languages other than English
- Translations of the interface

## License

By contributing, you agree that your contribution is licensed under the MIT license that
covers this project.
