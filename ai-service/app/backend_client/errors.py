class BackendApiError(Exception):
    def __init__(self, code: str, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


class BackendAuthenticationError(BackendApiError):
    pass


class BackendTimeoutError(BackendApiError):
    pass


class BackendUnavailableError(BackendApiError):
    pass


class BackendResponseError(BackendApiError):
    pass
