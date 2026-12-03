"""Exercise the transaction boundary used by account-scoped database operations."""

import unittest
from contextlib import contextmanager
from unittest.mock import MagicMock, Mock, call, patch
from uuid import uuid4

from app.db import close_pools, get_pool, user_connection


class DatabaseSessionTest(unittest.TestCase):
    def test_closed_pool_is_replaced_and_shutdown_allows_reopening(self):
        primary_url = "postgresql://primary.example.test/db"
        other_url = "postgresql://other.example.test/db"
        original, other, replacement, reopened = (Mock(closed=False) for _ in range(4))
        with (
            patch("app.db._pools", {}),
            patch("app.db.ConnectionPool", side_effect=[original, other, replacement, reopened]) as create,
        ):
            self.assertIs(get_pool(primary_url), original)
            self.assertIs(get_pool(other_url), other)
            self.assertIs(get_pool(primary_url), original)

            original.closed = True
            self.assertIs(get_pool(primary_url), replacement)
            self.assertIs(get_pool(other_url), other)

            close_pools()
            close_pools()
            other.close.assert_called_once_with()
            replacement.close.assert_called_once_with()
            original.close.assert_not_called()
            self.assertIs(get_pool(primary_url), reopened)

        self.assertEqual([invocation.kwargs["conninfo"] for invocation in create.call_args_list],
                         [primary_url, other_url, primary_url, primary_url])

    def test_failed_scope_setup_never_yields_a_connection(self):
        user = str(uuid4())
        scope_statements = [
            call("set local role odin_api"),
            call("select set_config('app.user_id', %s, true)", (user,)),
        ]
        original_factory, custom_factory = object(), object()
        for statement_number in (1, 2):
            with self.subTest(statement_number=statement_number):
                failure = ConnectionError("connection dropped during transaction setup")
                pool = MagicMock()
                lease = pool.connection.return_value
                connection = lease.__enter__.return_value
                connection.row_factory = original_factory
                connection.execute.side_effect = [None] * (statement_number - 1) + [failure]
                transaction = connection.transaction.return_value
                exits = []

                def finish_transaction(_kind, error, _traceback):
                    self.assertIs(error, failure)
                    self.assertIs(connection.row_factory, custom_factory)
                    exits.append("transaction")
                    return False

                def return_connection(_kind, error, _traceback):
                    self.assertIs(error, failure)
                    self.assertIs(connection.row_factory, original_factory)
                    exits.append("lease")
                    return False

                transaction.__exit__.side_effect = finish_transaction
                lease.__exit__.side_effect = return_connection

                with patch("app.db.get_pool", return_value=pool):
                    with self.assertRaises(ConnectionError) as caught:
                        with user_connection("postgresql://example.test/db", user, row_factory=custom_factory):
                            self.fail("Transaction setup must finish before yielding a connection")

                self.assertIs(caught.exception, failure)
                self.assertEqual(connection.execute.call_args_list, scope_statements[:statement_number])
                self.assertEqual(exits, ["transaction", "lease"])

    def test_failed_operation_rolls_back_before_the_connection_is_reused(self):
        first_user, second_user = str(uuid4()), str(uuid4())
        original_factory, custom_factory = object(), object()
        connection = Mock(row_factory=original_factory)
        pool = Mock()
        events = []

        @contextmanager
        def borrow():
            events.append("borrow")
            try:
                yield connection
            finally:
                self.assertIs(connection.row_factory, original_factory)
                events.append("return")

        @contextmanager
        def transaction():
            events.append("begin")
            try:
                yield
            except RuntimeError:
                events.append("rollback")
                raise
            else:
                events.append("commit")

        def execute(query, params=()):
            events.append((query, params))

        pool.connection.side_effect = borrow
        connection.transaction.side_effect = transaction
        connection.execute.side_effect = execute

        with patch("app.db.get_pool", return_value=pool):
            with self.assertRaisesRegex(RuntimeError, "caller failed"):
                with user_connection("postgresql://example.test/db", first_user, row_factory=custom_factory) as conn:
                    self.assertIs(conn, connection)
                    self.assertIs(conn.row_factory, custom_factory)
                    raise RuntimeError("caller failed")

            with user_connection("postgresql://example.test/db", second_user) as conn:
                self.assertIs(conn, connection)
                self.assertIs(conn.row_factory, original_factory)

        self.assertEqual(events, [
            "borrow", "begin",
            ("set local role odin_api", ()),
            ("select set_config('app.user_id', %s, true)", (first_user,)),
            "rollback", "return",
            "borrow", "begin",
            ("set local role odin_api", ()),
            ("select set_config('app.user_id', %s, true)", (second_user,)),
            "commit", "return",
        ])
