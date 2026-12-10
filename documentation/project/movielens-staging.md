# MovieLens staging comparison

The existing recommendations endpoint can use MovieLens movie neighbors when the
backend environment sets `MOVIELENS_MODEL_VERSION` to an imported version.
Leave it empty to serve the existing ranker. The raw data and derived export
belong outside Git.

1. In the MovieLens checkout, run `python tools/movielens/benchmark_movielens.py --dataset <archive>` against the official MovieLens
   32M archive and retain the matching `benchmark.json` and `movie_neighbors.csv`.
2. Apply the migration through the normal OdinStreamTest deployment workflow.
   Use a migration administrator connection in the process environment as
   `MOVIELENS_DATABASE_URL`. Import the export with:

   ```powershell
   python backend/scripts/import_movielens_neighbors.py --project-ref xsmxiyiviclsswrxnaur --csv <path-to-export>
   ```

3. Baseline each selected demo viewer on
   `GET /api/me/recommendations?limit=12`. Save the ordered titles, reasons,
   response code, and request timing. Repeat with `streaming_only=true`.
4. Set the backend flag on the **test API service** to the version from the
   benchmark report, then restart or deploy the test service. Repeat the same
   requests. Confirm that a viewer with several positive movie ratings sees
   verified movie candidates, already-rated titles stay excluded, the streaming
   filter still works, and TV candidates are available through the existing ranker.
5. Clear the environment variable and restart to restore the baseline. Retain the
   imported rows so the same experiment can be repeated.

The benchmark measures expected movie-ranking utility on MovieLens. The
staging comparison measures serving behavior and latency. Review GroupLens's
license before deploying the export for commercial or revenue-bearing use.
