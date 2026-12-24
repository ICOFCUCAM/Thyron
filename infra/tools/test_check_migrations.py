#!/usr/bin/env python3
"""Tests for the zero-downtime migration check.

Run: python3 -I infra/tools/test_check_migrations.py
"""
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_migrations as c  # noqa: E402


def findings(sql):
    with tempfile.NamedTemporaryFile("w", suffix=".sql", delete=False) as f:
        f.write(sql)
    try:
        return c.check_file(f.name)
    finally:
        os.unlink(f.name)


class Destructive(unittest.TestCase):
    def test_flags_each_contract_statement(self):
        for sql in ["DROP TABLE content.old;", "DROP SCHEMA legacy CASCADE;", "DROP VIEW v;", "DROP MATERIALIZED VIEW mv;", "DROP TYPE t;",
                    "DROP SEQUENCE s;", "ALTER TABLE a.b DROP COLUMN c;", "ALTER TABLE a.b DROP c;", "ALTER TABLE a.b RENAME TO c;",
                    "ALTER TABLE a.b RENAME COLUMN c TO d;", "ALTER TABLE a.b ALTER COLUMN c TYPE bigint;",
                    "ALTER TABLE a.b ALTER c SET DATA TYPE text;", "ALTER TABLE a.b ALTER COLUMN c SET NOT NULL;", "ALTER TYPE t RENAME VALUE 'a' TO 'b';",
                    "TRUNCATE a.b;", "DELETE FROM a.b;", "ALTER SCHEMA a RENAME TO b;"]:
            with self.subTest(sql=sql):
                self.assertEqual(len(findings(sql)), 1, sql)

    def test_expand_statements_pass(self):
        sql = """
        CREATE TABLE a.b (id uuid PRIMARY KEY);
        ALTER TABLE a.b ADD COLUMN c text;
        ALTER TABLE a.b DROP CONSTRAINT b_check;
        ALTER TABLE a.b ALTER COLUMN c DROP NOT NULL;
        ALTER TABLE a.b ALTER COLUMN c DROP DEFAULT;
        DROP POLICY p ON a.b;
        DROP INDEX a.i;
        DROP TRIGGER t ON a.b;
        DROP FUNCTION IF EXISTS a.f(uuid);
        DELETE FROM a.b WHERE c IS NULL;
        UPDATE a.b SET c = 'x';
        CREATE OR REPLACE FUNCTION a.f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN DELETE FROM a.b; TRUNCATE a.b; DROP TABLE a.c; END $$;
        DO $body$ BEGIN EXECUTE 'DROP TABLE x'; END $body$;
        COMMENT ON TABLE a.b IS 'DROP TABLE is not a statement here; nor ''TRUNCATE''';
        -- DROP TABLE in a comment
        /* DROP TABLE in a block comment; */
        """
        self.assertEqual(findings(sql), [])

    def test_marker_on_the_line_or_directly_above(self):
        self.assertEqual(findings("DROP TABLE a.old; -- thyron:destructive contract step: unused since release 1.4\n"), [])
        self.assertEqual(findings("-- thyron:destructive contract step: unused since release 1.4\nALTER TABLE a.b\n  DROP COLUMN c;\n"), [])
        # A reason is required, and a marker two lines above does not count.
        self.assertIn("marker without a reason", findings("DROP TABLE a.old; -- thyron:destructive\n")[0])
        self.assertEqual(len(findings("-- thyron:destructive contract step: unused since release 1.4\n\nDROP TABLE a.old;\n")), 1)

    def test_reports_the_line(self):
        out = findings("CREATE TABLE a.b (id int);\n\n-- a comment\nTRUNCATE a.b;\n")
        self.assertEqual(len(out), 1)
        self.assertIn(":4: truncate", out[0])

    def test_the_repository_passes(self):
        self.assertEqual(c.main(["check_migrations.py"]), 0)

    def test_usage(self):
        self.assertEqual(c.main(["check_migrations.py", "--nope"]), 2)


if __name__ == "__main__":
    unittest.main()
