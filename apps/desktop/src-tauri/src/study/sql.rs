use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{Connection, Result};

/// Datasets each learner query is run on.
pub const DATASETS: usize = 3;

pub fn correct(query: &str) -> bool {
    let query = query.trim().trim_end_matches(';').trim_end();
    if query.is_empty() || query.contains(';') {
        return false;
    }
    [
        ("INSERT INTO scores VALUES (2), (6), (NULL);", Some(4.0)),
        (
            "INSERT INTO scores VALUES (-10), (5), (30), (NULL);",
            Some(25.0 / 3.0),
        ),
        ("INSERT INTO scores VALUES (NULL);", None),
    ]
    .into_iter()
    .all(|(data, expected)| check(query, data, expected).unwrap_or(false))
}

fn check(query: &str, data: &str, expected: Option<f64>) -> Result<bool> {
    let mut db = Connection::open_in_memory()?;
    db.execute_batch("CREATE TABLE scores (points REAL)")?;
    db.execute_batch(data)?;
    db.authorizer(Some(|context: AuthContext<'_>| match context.action {
        AuthAction::Select
        | AuthAction::Read {
            table_name: "scores",
            ..
        } => Authorization::Allow,
        AuthAction::Function { function_name }
            if ["avg", "sum", "count", "nullif", "cast", "coalesce"].contains(&function_name) =>
        {
            Authorization::Allow
        }
        _ => Authorization::Deny,
    }))?;
    db.progress_handler(10_000, Some(|| true))?;
    let mut statement = db.prepare(query)?;
    if statement.column_count() != 1 || !statement.readonly() {
        return Ok(false);
    }
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else {
        return Ok(false);
    };
    let result = row.get::<_, Option<f64>>(0)?;
    if rows.next()?.is_some() {
        return Ok(false);
    }
    Ok(match (result, expected) {
        (Some(actual), Some(expected)) => (actual - expected).abs() < 0.00001,
        (None, None) => true,
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::correct;

    #[test]
    fn checks_the_query_on_multiple_in_memory_datasets() {
        assert!(correct("SELECT AVG(points) FROM scores;"));
        assert!(!correct("SELECT 4.0"));
        assert!(!correct("SELECT COUNT(points) FROM scores"));
        assert!(!correct("SELECT points FROM scores"));
    }

    #[test]
    fn rejects_writes_extensions_and_queries_outside_the_exercise() {
        assert!(!correct("DROP TABLE scores"));
        assert!(!correct("SELECT load_extension('example')"));
        assert!(!correct("SELECT name FROM sqlite_schema"));
    }
}
