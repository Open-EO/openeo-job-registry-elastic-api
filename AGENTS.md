# Agent Guidance

- Use Node.js 26 or newer; the project declares `engines.node` as `>=26`.
- For application changes, run the focused Jest tests and `npm run build`. The CI workflow also runs `npm run test:cov` and builds the Elasticsearch and DocumentDB Docker targets.
- When changing GitHub Actions workflows, keep Node setup actions on the current major version used by the workflow and validate with `actionlint` and `git diff --check` when available.
- PR container images are published only for same-repository pull requests because publishing requires the repository's package-write token. Keep fork pull requests limited to build and test checks.
- Keep PR images identifiable by PR number and commit SHA, and ensure the matching GHCR package is removed when the pull request closes.

## Job stores and migrations

- Keep `/v2/jobs` backend-neutral through `JobRegistryService` and `JobStore`; the legacy `/jobs` API is Elasticsearch-only. Register backend-specific configuration, providers, routes, and health checks together in `JobsModule`.
- Load and validate only the selected backend's configuration. Use the typed `ConfigService` accessors, including `getElasticsearchHosts()` for both the client and health probe.
- Treat Azure DocumentDB as the MongoDB-compatible vCore service. Preserve the collection, collation, TLS, pagination, and conditional-write constraints described in the [README](README.md).
- Manage DocumentDB indexes with `migrate-mongo`; never edit an applied migration. Migrations must be rerunnable after partial execution, compatible with older API versions, and run as a single deployment job; see the [README](README.md) for permissions and recovery.
- DocumentDB integration tests are skipped unless `TEST_DOCUMENTDB_URL` is set. Use a dedicated test server where the test user can create and drop databases; local MongoDB tests do not replace validation against Azure DocumentDB.
- The default Docker target and unqualified release tags are Elasticsearch. The DocumentDB target includes migration files; preserve both image targets and their corresponding CI builds and tags.

## API and client contracts

- In Passport strategies, an inactive token must fail authentication: do not return a truthy user object such as `{}` with no error or failure info. Keep a regression test for the verification callback.
- Keep the API ETag backed by `_registry.etag` consistent across service, storage, and tests. Do not return an empty ETag for legacy records; strict `If-Match` must still distinguish later writes.
- For optional numeric parameters, distinguish omission (`undefined`/`None`) from explicit values such as `0`, then validate the supplied value before selecting a default or unbounded behavior.
- Encode identifiers inserted into URL path segments, including `Location` headers, and cover reserved characters in tests.
- Keep OpenAPI schemas aligned with runtime DTO validation, especially for union fields; use `oneOf` when validation accepts multiple JSON types.
- Before deleting or moving documentation, search for incoming links and update them in the same change.

## openEO driver clients

- `/v2/jobs` is consumed by `ElasticJobRegistryV2` in [openeo-python-driver](https://github.com/Open-EO/openeo-python-driver) (`openeo_driver/jobregistry_v2.py`, added in [Open-EO/openeo-python-driver#570](https://github.com/Open-EO/openeo-python-driver/pull/570)), used by the [openeo-geopyspark-driver](https://github.com/Open-EO/openeo-geopyspark-driver) webapp, job tracker, batch jobs and [`scripts/job_cleaner.py`](https://github.com/Open-EO/openeo-geopyspark-driver/blob/master/scripts/job_cleaner.py) (wired up in [Open-EO/openeo-geopyspark-driver#2036](https://github.com/Open-EO/openeo-geopyspark-driver/pull/2036)). With the DocumentDB store only `/v2/jobs` is served, so the drivers must run with `ejr_api_version="v2"` (or `OPENEO_EJR_API_VERSION=v2` for the job cleaner). Check any change to v2 routes, DTOs, status codes or headers against that client.
- The client depends on these behaviors; changing them breaks it:
  - Create returns `201`; `GET` returns `404` for missing or deleted jobs and always sets an `ETag`. The client refuses to write without one.
  - The client checks `backend_id` and `user_id` itself after `GET /v2/jobs/{id}`; the API does not filter reads by user.
  - Every `PATCH` and `DELETE` is sent with `If-Match`, and `412` triggers a re-read and retry (3 attempts, no backoff). Delete returns `204`.
  - Listings always request `fields` including `job_id`, `user_id`, `created`, `status` and `updated`, plus caller fields such as the job tracker's `application_id`, `title`, `job_options`, `dependencies`, `dependency_usage` and `results_metadata_uri`. Because the global `ValidationPipe` uses `forbidNonWhitelisted`, removing a name from `JOB_FIELDS` or a DTO turns those calls into `400`s.
  - The `next_page` continuation is passed through verbatim as a JSON string in the openEO `cursor` URL parameter, and a `400` on a request with `next_page` is reported to users as `InvalidPagination`. Keep `next_page` JSON-serializable and its validation errors at `400`.
  - With `ejr_preserialize_process` the client sends `process` as a JSON string and deserializes whatever `GET` returns, so both forms must round-trip.
- The driver obtains tokens through openEO's client-credentials helper ([`openeo_driver/util/auth.py`](https://github.com/Open-EO/openeo-python-driver/blob/master/openeo_driver/util/auth.py)), which only requests the `openid` scope. An Entra token for this API needs `<audience>/.default`, so Entra-protected deployments need a driver-side fix before the backend can authenticate. Keep this in mind when changing auth.

## Live compatibility check with the Python client

Unit and e2e tests here do not exercise the real client. To check both together without OIDC or Azure:

1. Start MongoDB (`docker run -d --rm --name ejr-check -p 27099:27017 mongo:7`) and apply migrations with `DOCUMENTDB_MIGRATION_URL=mongodb://localhost:27099 DOCUMENTDB_DATABASE=ejrcheck DOCUMENTDB_TLS=false npm run documentdb:migrate`.
2. Serve `JobsModule.register('documentdb')` from a temporary script with the same `ValidationPipe` options as `src/main.ts`, plus a stub `/health` route. The auth guard is registered in `AppModule`, not `JobsModule`, so no token is needed. Run it with `npx ts-node -T` and `DOCUMENTDB_URL`, `DOCUMENTDB_DATABASE` and `DOCUMENTDB_TLS=false`.
3. Run the client with `PYTHONPATH` set to a local checkout of [openeo-python-driver](https://github.com/Open-EO/openeo-python-driver) on the branch under test; an installed egg may shadow the branch code. Replace `registry._access_token_helper` with a stub object that has `get_access_token()` and `invalidate_cache()`, since the real helper's methods are read-only.
4. Exercise the driver call paths: create, get, `set_status`, dependency and results-metadata setters, `list_active_jobs` with the job tracker's arguments, paged `list_user_jobs` with string-typed URL parameters, `get_all_started_jobs_before` plus `delete_job`, and concurrent writes to one job. Run with and without `preserialize_process`.
5. Remove the temporary server script and the container afterwards. MongoDB does not replace validation against Azure DocumentDB.

## Known test noise

- Two legacy `DatabaseService` tests (`src/jobs/services/database/database.service.spec.ts`) time out at 5 s in a full `jest` run. They cover the v1 Elasticsearch path, not jobs-v2.
