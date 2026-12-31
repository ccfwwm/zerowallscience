---
kind: upgrade-guide
description: ZeroWall account clients no longer receive the saved password from savedLogin().
---

# Restore a saved ZeroWall account

English | [中文](guide.zh.md)

## Change

The ZeroWall AI Cloud plugin keeps the saved password in the host credential store. The `zerowallAccount.savedLogin()` response no longer contains `password`. Clients can display an account hint and offer to continue with the saved account.

## Migration

1. Remove reads of `savedLogin().password` and password autofill based on the response.
2. Call `zerowallAccount.relogin()` to restore the saved account. If no saved login exists, show the sign-in form.
3. Verify that the account opens and the saved-login response contains no password.
