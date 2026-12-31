module.exports = {
    dependency: {
        platforms: {
            kepler: {
                "autolink": {
                    "LocalHttpServer": {
                        "libraryName": "libLocalHttpServer.so",
                        "linkDynamic": true,
                        "provider": "application",
                        "components": [],
                        "turbomodules": [
                            "LocalHttpServer"
                        ]
                    }
                }
            },
        },
    },
};